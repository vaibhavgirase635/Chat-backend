import { applicationDefault, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { Pool } from "pg";
import { createApp } from "./app";

const { DATABASE_URL, FIREBASE_PROJECT_ID, FIRESTORE_EMULATOR_HOST } = process.env;
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? "3000");

if (!DATABASE_URL || !FIREBASE_PROJECT_ID) {
  throw new Error("Set DATABASE_URL and FIREBASE_PROJECT_ID before starting.");
}
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

const pool = new Pool({ connectionString: DATABASE_URL });
pool.on("error", (error) => console.error("Idle PostgreSQL connection error", error));
const firebase = initializeApp({
  projectId: FIREBASE_PROJECT_ID,
  ...(FIRESTORE_EMULATOR_HOST ? {} : { credential: applicationDefault() }),
});
const firestore = getFirestore(firebase);
const server = createApp(pool, firestore).listen(port, host, () => {
  console.log(`Chat API listening on http://${host}:${port}`);
});

function shutdown(): void {
  server.close(() => {
    void Promise.all([pool.end(), firestore.terminate()]).catch((error: unknown) => {
      console.error("Shutdown failed", error);
      process.exitCode = 1;
    });
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
