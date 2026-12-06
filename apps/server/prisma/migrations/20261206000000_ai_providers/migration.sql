-- AI provider per client: Gemini, OpenAI, Anthropic, xAI or any OpenAI-compatible API.
-- The key moves from the server .env (GEMINI_API_KEY) to the dashboard, encrypted like the Evolution key.

-- CreateEnum
CREATE TYPE "AiProvider" AS ENUM ('gemini', 'openai', 'anthropic', 'xai', 'custom');

-- AlterTable: keep the chosen model, under a provider-neutral name
ALTER TABLE "Client" RENAME COLUMN "geminiModel" TO "aiModel";
ALTER TABLE "Client" ALTER COLUMN "aiModel" SET DEFAULT 'gemini-3.8-flash';
ALTER TABLE "Client" ADD COLUMN     "aiProvider" "AiProvider" NOT NULL DEFAULT 'gemini',
ADD COLUMN     "aiApiKeyEnc" TEXT,
ADD COLUMN     "aiBaseUrl" TEXT;
