-- AlterTable
ALTER TABLE "users" ADD COLUMN     "token_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pending_login_jti" VARCHAR(64),
ADD COLUMN     "pending_login_attempts" INTEGER NOT NULL DEFAULT 0;

-- Stored refresh-token digests switch from bcrypt to SHA-256; old bcrypt
-- values can never match again, so drop them explicitly.
UPDATE "users" SET "hashed_refresh_token" = NULL;
