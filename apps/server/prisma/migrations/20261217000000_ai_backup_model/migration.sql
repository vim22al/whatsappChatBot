-- Backup AI model: a second model of the client's provider, tried with the same key when the
-- main model is busy (e.g. Gemini 503 "high demand"). Null = retry the main model instead.

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "aiBackupModel" TEXT;
