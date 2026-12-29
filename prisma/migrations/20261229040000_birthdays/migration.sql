-- CreateTable
CREATE TABLE "birthdays" (
    "guild_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "day" INTEGER NOT NULL,
    "announced_on" DATE,

    CONSTRAINT "birthdays_pkey" PRIMARY KEY ("guild_id","user_id")
);
