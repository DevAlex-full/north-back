-- A retenção executa a cada tick e filtra histórico terminal por createdAt.
-- Índice aditivo: nenhuma tabela, coluna ou linha existente é alterada.
CREATE INDEX "automation_executions_status_createdAt_idx" ON "automation_executions"("status", "createdAt");
