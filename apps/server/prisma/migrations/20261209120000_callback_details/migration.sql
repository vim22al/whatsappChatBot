-- Call-back details: when a customer asks for a call, the bot can first ask for their name,
-- company / hospital and problem (per client, off while the text is empty), and saves them in the CRM lead.

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "callbackAskReply" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "callbackAskedAt" TIMESTAMP(3);
