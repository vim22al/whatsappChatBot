-- Perfex CRM leads: when a customer asks for a call, the bot saves a lead in the client's Perfex CRM
-- through the REST API module. Settings per client (token encrypted like the other keys); the lead id
-- and the last push error are kept on the contact.

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "crmEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "crmUrl" TEXT,
ADD COLUMN     "crmApiTokenEnc" TEXT,
ADD COLUMN     "crmLeadSourceId" INTEGER,
ADD COLUMN     "crmLeadStatusId" INTEGER,
ADD COLUMN     "crmAssignedStaffId" INTEGER;

-- AlterTable
ALTER TABLE "Contact" ADD COLUMN     "crmLeadId" INTEGER,
ADD COLUMN     "crmLeadAt" TIMESTAMP(3),
ADD COLUMN     "crmError" TEXT;
