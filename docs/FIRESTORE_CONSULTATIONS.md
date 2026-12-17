# Firestore consultation rooms

The NestJS API reads the existing `consultation/consultation-nakes/messages` collection in the Firebase project used by the mobile apps (`nakes-homecare-app`). It does not copy or migrate chat data. The Firebase Admin SDK uses Application Default Credentials and runs only on the server.

Set `FIREBASE_PROJECT_ID=nakes-homecare-app` and point `GOOGLE_APPLICATION_CREDENTIALS` to a service-account JSON file readable by the API process. Keep that JSON file outside the repository. In Docker, mount the file into the API container and set the path inside the container. Without `FIREBASE_PROJECT_ID`, consultation requests return `503 FIRESTORE_NOT_CONFIGURED`.

Customer bearer tokens authorize:

| Method | Path | Action |
| --- | --- | --- |
| GET | `/api/v1/customer/consultations` | List up to 50 rooms per customer identifier, newest first |
| GET | `/api/v1/customer/consultations/:roomId` | Read one owned room and its messages |
| POST | `/api/v1/customer/consultations/:roomId/messages` | Send `{ "message": "..." }` (1–2000 characters) |
| DELETE | `/api/v1/customer/consultations/:roomId` | Finish and delete the room, matching the current app |

The API accepts rooms whose `customerId` is the current customer UUID or their imported Laravel `legacyId` (string or number). It checks ownership again in the Firestore transaction before sending or deleting. Unknown and other customers' rooms both return 404. Dates in API responses are ISO 8601 UTC strings.

In `nakes-homecare`, `BACKEND=nest` now uses these API endpoints for the customer chat list, detail, send, and finish actions. The detail screen polls the API every five seconds for partner messages. Firebase is not initialized in this mode. The partner app still uses Firestore directly. The customer app's old backend mode keeps its existing Firestore flow.

Run the customer app with `--dart-define=BACKEND=nest` and `--dart-define=API_BASE_URL=https://<nest-api-host>/api`; the app adds `/v1` to that base URL.

NestJS orders currently have only `HOMECARE` and `ON_SITE` modes. The NestJS payment screen checks the server's payment status and does not create a consultation room for those visits. Adding chat rooms for new orders needs an explicit rule for which orders should have chat; it must be enforced by the backend when creating a room.
