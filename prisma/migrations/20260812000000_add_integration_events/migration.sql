-- CreateTable
CREATE TABLE "integration_events" (
    "id" TEXT NOT NULL,
    "userId" TEXT,
    "integration" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "correlationId" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "attemptNumber" INTEGER NOT NULL DEFAULT 1,
    "durationMs" INTEGER,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "integration_events_integration_createdAt_idx" ON "integration_events"("integration", "createdAt");

CREATE INDEX "integration_events_status_createdAt_idx" ON "integration_events"("status", "createdAt");

CREATE INDEX "integration_events_correlationId_idx" ON "integration_events"("correlationId");

CREATE INDEX "integration_events_userId_createdAt_idx" ON "integration_events"("userId", "createdAt");

-- Foreign key com ON DELETE SET NULL: o evento é telemetria/histórico e
-- sobrevive à exclusão da conta do usuário, perdendo apenas a associação.
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Índice isolado para "idempotencyKey" NÃO é criado de propósito: a coluna
-- é opcional e não-única, e nenhuma consulta desta fase a busca isoladamente.
