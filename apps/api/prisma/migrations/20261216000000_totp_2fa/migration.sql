-- AlterTable
ALTER TABLE "User" ADD COLUMN     "totpEnabledAt" TIMESTAMP(3),
ADD COLUMN     "totpLastUsedStep" INTEGER,
ADD COLUMN     "totpRecoveryCodesJson" TEXT,
ADD COLUMN     "totpSecretEncrypted" TEXT;
