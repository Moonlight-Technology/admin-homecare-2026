-- Data only: the facility document requirement collected by the partner app together with the responsible
-- person's NIK. Same row as prisma/seed.ts, so environments that are deployed but never re-seeded get it too.
-- Optional on purpose (clinics registered on the web have no responsible person); operations can make it
-- mandatory in Master Data. Does nothing if the code already exists.
INSERT INTO "document_requirements" ("id", "code", "ownerType", "name", "description", "mandatory", "active", "sortOrder", "createdAt", "updatedAt")
VALUES (gen_random_uuid(), 'KTP_PENANGGUNG_JAWAB', 'FACILITY', 'KTP penanggung jawab', 'KTP penanggung jawab / pimpinan klinik, sesuai NIK yang diisi.', false, true, 4, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;
