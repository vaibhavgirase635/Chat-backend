# Chat backend

An Express API in strict TypeScript. PostgreSQL stores users and one-to-one chat membership. Firestore stores messages, per-user read receipts, and last-seen positions.

## Run locally

Use Node.js 22.9 or newer, PostgreSQL with the `chat` database already created, and a Firestore emulator or Firebase project.

1. Copy `.env.example` to `.env` and set `DATABASE_URL`.
2. Apply the schema and insert two sample users with `psql`. Replace the example connection URL with the value from your environment.

   ```sh
   psql "postgresql://postgres:vaibhav123@localhost:5432/chat" -v ON_ERROR_STOP=1 -f sql/schema.sql
   psql "postgresql://postgres:vaibhav123@localhost:5432/chat" -v ON_ERROR_STOP=1 -c "INSERT INTO users (id) VALUES ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002') ON CONFLICT DO NOTHING;"
   ```

3. Start the emulator in a separate terminal using the Firebase CLI and Java. Use the same project ID in both terminals.

   ```sh
   firebase emulators:start --only firestore --project demo-chat
   ```

   To use a Firebase project, create its default Firestore database, set `FIREBASE_PROJECT_ID`, remove `FIRESTORE_EMULATOR_HOST`, and configure Application Default Credentials for the server. The included Firestore rules deny direct client access. The Firebase Admin SDK accesses Firestore through server credentials.

4. Install dependencies, compile, and start.

   ```sh
   npm ci
   npm run build
   npm start
   ```

The API listens on `http://127.0.0.1:3000` by default. It trusts request-supplied user IDs, and a chat ID alone is sufficient to retrieve messages. Keep the API on a trusted interface. A public deployment requires an authentication layer that binds each request to a verified user and checks read access.

## API

Send JSON with `Content-Type: application/json` on POST requests. User, chat, and message IDs are UUIDs. Errors return an object with an `error` string.

| Endpoint | Input | Success |
| --- | --- | --- |
| `POST /chat/create` | `{ "userAId": "...", "userBId": "..." }` | 200 and `{ "chatId": "..." }`. Reversing the user IDs returns the same chat. Both users must already exist. |
| `POST /chat/:chatId/message/send` | `{ "senderId": "...", "text": "Hello" }` | 201 and the stored message. Text must be nonblank and at most 4,000 characters. |
| `GET /chat/:chatId/messages?limit=50` | Optional limit from 1 to 100, default 50 | 200 and a JSON array of the newest messages, ordered oldest to newest. Equal timestamps are ordered by message ID. |
| `POST /chat/:chatId/message/:messageId/read` | `{ "userId": "..." }` | 204. Repeated requests preserve the first read timestamp. |
| `POST /chat/:chatId/lastseen` | `{ "userId": "...", "messageId": "..." }` | 204. An older message leaves the current position in place. |
| `GET /user/:userId/chats` | User ID in the path | 200 and a JSON array of `{ "chatId": "...", "memberIds": ["...", "..."] }`. |

A message contains `messageId`, `senderId`, `text`, `createdAt` as an ISO 8601 string, and `readReceipts` as a map from user IDs to ISO 8601 timestamps. Last-seen updates are tracked independently from read receipts.

Firestore paths are `chats/{chatId}/messages/{messageId}` and `chats/{chatId}/lastSeen/{userId}`. Each last-seen document contains `messageId`, `messageCreatedAt`, and `updatedAt`. PostgreSQL enforces one chat per pair through a unique constraint, and Firestore transactions protect read receipts and last-seen updates from concurrent writes.
