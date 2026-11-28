import { randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { FieldPath, FieldValue, Timestamp, type Firestore } from "firebase-admin/firestore";
import type { Pool } from "pg";

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

type ChatRow = { id: string; member_a_id: string; member_b_id: string };
type StoredMessage = { senderId: string; text: string; createdAt: Timestamp; readReceipts?: Record<string, Timestamp> };
type LastSeen = { messageId: string; messageCreatedAt: Timestamp };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function id(value: unknown, name: string): string {
  if (typeof value !== "string" || value.length !== 36 || !uuid.test(value)) {
    throw new HttpError(400, `${name} must be a UUID`);
  }
  return value.toLowerCase();
}

function bodyFields(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Expected a JSON object");
  }
  return body as Record<string, unknown>;
}

function memberIds(chat: ChatRow): [string, string] {
  return [chat.member_a_id, chat.member_b_id];
}

function serializeMessage(messageId: string, message: StoredMessage) {
  return {
    messageId,
    senderId: message.senderId,
    text: message.text,
    createdAt: message.createdAt.toDate().toISOString(),
    readReceipts: Object.fromEntries(
      Object.entries(message.readReceipts ?? {}).map(([userId, readAt]) => [
        userId, readAt.toDate().toISOString(),
      ]),
    ),
  };
}

export function createApp(pool: Pool, firestore: Firestore) {
  const app = express();
  app.use(express.json({ limit: "32kb" }));

  const chatDocuments = firestore.collection("chats");
  const messages = (chatId: string) => chatDocuments.doc(chatId).collection("messages");

  async function requireChat(chatId: string, userId?: string): Promise<void> {
    const result = await pool.query<ChatRow>(
      "SELECT id, member_a_id, member_b_id FROM chats WHERE id = $1",
      [chatId],
    );
    const chat = result.rows[0];
    if (!chat) throw new HttpError(404, "Chat not found");
    if (userId !== undefined && !memberIds(chat).includes(userId)) {
      throw new HttpError(403, "User is not a member of this chat");
    }
  }

  app.post("/chat/create", async (req, res) => {
    const body = bodyFields(req.body);
    const [memberA, memberB] = [id(body.userAId, "userAId"), id(body.userBId, "userBId")].sort();
    if (memberA === memberB) throw new HttpError(400, "Chat requires two distinct users");

    const result = await pool.query<{ id: string }>(
      `INSERT INTO chats (id, member_a_id, member_b_id)
       SELECT $1, a.id, b.id FROM users a CROSS JOIN users b
       WHERE a.id = $2 AND b.id = $3
       ON CONFLICT (member_a_id, member_b_id)
       DO UPDATE SET member_a_id = EXCLUDED.member_a_id
       RETURNING id`,
      [randomUUID(), memberA, memberB],
    );
    const chat = result.rows[0];
    if (!chat) throw new HttpError(404, "Both users must exist");
    res.json({ chatId: chat.id });
  });

  app.post("/chat/:chatId/message/send", async (req, res) => {
    const chatId = id(req.params.chatId, "chatId");
    const body = bodyFields(req.body);
    console.log("body", body);
    const senderId = id(body.senderId, "senderId");
    const { text } = body;
    if (typeof text !== "string" || text.trim().length === 0 || text.length > 4000) {
      throw new HttpError(400, "text must contain between 1 and 4000 characters");
    }

    await requireChat(chatId, senderId);
    const ref = messages(chatId).doc(randomUUID());
    await ref.create({ senderId, text, createdAt: FieldValue.serverTimestamp() });
    const stored = (await ref.get()).data() as StoredMessage;
    res.status(201).json(serializeMessage(ref.id, stored));
  });

  app.get("/chat/:chatId/messages", async (req, res) => {
    const chatId = id(req.params.chatId, "chatId");
    const rawLimit = req.query.limit ?? "50";
    if (typeof rawLimit !== "string" || !/^[1-9][0-9]{0,2}$/.test(rawLimit) || Number(rawLimit) > 100) {
      throw new HttpError(400, "limit must be an integer between 1 and 100");
    }

    await requireChat(chatId);
    const page = await messages(chatId)
      .orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc")
      .limit(Number(rawLimit))
      .get();
    res.json(page.docs.map((doc) => serializeMessage(doc.id, doc.data() as StoredMessage)).reverse());
  });

  app.post("/chat/:chatId/message/:messageId/read", async (req, res) => {
    const chatId = id(req.params.chatId, "chatId");
    const messageId = id(req.params.messageId, "messageId");
    const userId = id(bodyFields(req.body).userId, "userId");

    await requireChat(chatId, userId);
    const ref = messages(chatId).doc(messageId);
    const receiptPath = new FieldPath("readReceipts", userId);
    await firestore.runTransaction(async (tx) => {
      const message = await tx.get(ref);
      if (!message.exists) throw new HttpError(404, "Message not found");
      if (message.get(receiptPath) === undefined) {
        tx.update(ref, receiptPath, FieldValue.serverTimestamp());
      }
    });
    res.sendStatus(204);
  });

  app.post("/chat/:chatId/lastseen", async (req, res) => {
    const chatId = id(req.params.chatId, "chatId");
    const body = bodyFields(req.body);
    const userId = id(body.userId, "userId");
    const messageId = id(body.messageId, "messageId");

    await requireChat(chatId, userId);
    const messageRef = messages(chatId).doc(messageId);
    const seenRef = chatDocuments.doc(chatId).collection("lastSeen").doc(userId);
    await firestore.runTransaction(async (tx) => {
      const [message, seen] = await tx.getAll(messageRef, seenRef);
      if (!message.exists) throw new HttpError(404, "Message not found");

      const { createdAt } = message.data() as StoredMessage;
      const previous = seen.data() as LastSeen | undefined;
      if (previous) {
        const timeOrder = createdAt.seconds - previous.messageCreatedAt.seconds
          || createdAt.nanoseconds - previous.messageCreatedAt.nanoseconds;
        if (timeOrder < 0 || (timeOrder === 0 && messageId <= previous.messageId)) return;
      }
      tx.set(seenRef, { messageId, messageCreatedAt: createdAt, updatedAt: FieldValue.serverTimestamp() });
    });
    res.sendStatus(204);
  });

  app.get("/user/:userId/chats", async (req, res) => {
    const userId = id(req.params.userId, "userId");
    const result = await pool.query<ChatRow>(
      `SELECT id, member_a_id, member_b_id FROM chats
       WHERE member_a_id = $1 OR member_b_id = $1
       ORDER BY created_at DESC, id DESC`,
      [userId],
    );
    res.json(result.rows.map((chat) => ({ chatId: chat.id, memberIds: memberIds(chat) })));
  });

  app.use((_req, res) => {
    res.status(404).json({ error: "Route not found" });
  });

  const handleError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error instanceof Error && "type" in error) {
      if (error.type === "entity.parse.failed") {
        res.status(400).json({ error: "Malformed JSON" });
        return;
      }
      if (error.type === "entity.too.large") {
        res.status(413).json({ error: "Request body is too large" });
        return;
      }
    }
    if (error instanceof URIError) {
      res.status(400).json({ error: "Invalid URL encoding" });
      return;
    }
    console.error(error);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(handleError);
  return app;
}
