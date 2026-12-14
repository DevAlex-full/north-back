# 🧭 North — Backend API

Sistema pessoal de organização de rotina, finanças e produtividade.

## 🚀 Stack

- **Runtime:** Node.js + TypeScript Strict
- **Framework:** Fastify
- **ORM:** Prisma
- **Banco:** PostgreSQL (Supabase)
- **Auth:** JWT + Refresh Token
- **Validação:** Zod
- **Deploy:** Render

---

## 🔐 Segurança (v2)

- **Access Token** assinado via `@fastify/jwt` usando `JWT_SECRET`.
- **Refresh Token** assinado separadamente via `jsonwebtoken` usando `JWT_REFRESH_SECRET` — secret diferente do access token, com rotação a cada uso (o token antigo é revogado ao gerar um novo).
- **Validação Zod** em `request.body`, `request.params` e `request.query` de todos os endpoints (`src/validators/*.validator.ts`).
- **Geração automática de tarefas diárias**: `TaskService.ensureTasksForDate()` cria as tarefas do dia a partir dos `ScheduleBlock` ativos para o dia da semana, sem duplicar, sempre que o dashboard ou a agenda são consultados.

---

## 📦 Changelog v2

- ✅ Corrigido: refresh token usava o mesmo secret do access token.
- ✅ Adicionado: validação Zod em 10 controllers que recebiam `request.body as any`.
- ✅ Corrigido: dashboard ficava vazio no dia seguinte ao seed (tarefas agora são geradas automaticamente a partir da rotina semanal).
- ✅ Adicionada dependência `jsonwebtoken` + `@types/jsonwebtoken`.
- ✅ `pino-pretty` e `dotenv` movidos para `devDependencies`.

---

## ⚙️ Pré-requisitos

- Node.js 18+
- npm ou yarn
- PostgreSQL (local ou Supabase)

---

## 🛠️ Instalação

```bash
# 1. Clone o repositório
git clone <repo-url>
cd north-backend

# 2. Instale as dependências
npm install

# 3. Configure o ambiente
cp .env.example .env
# Edite o .env com suas credenciais

# 4. Gere o Prisma Client
npm run db:generate

# 5. Execute as migrations
npm run db:migrate

# 6. Rode o seed inicial
npm run db:seed

# 7. Inicie o servidor
npm run dev
```

---

## 🌍 Variáveis de Ambiente

```env
DATABASE_URL="postgresql://USER:PASSWORD@HOST:PORT/DATABASE?schema=public"
JWT_SECRET="sua-chave-secreta-jwt"
JWT_REFRESH_SECRET="sua-chave-secreta-refresh"
JWT_EXPIRES_IN="15m"
JWT_REFRESH_EXPIRES_IN="7d"
PORT=3000
NODE_ENV="development"
CORS_ORIGIN="*"
```

---

## 🗄️ Banco de Dados (Supabase)

1. Crie um projeto em [supabase.com](https://supabase.com)
2. Vá em **Settings → Database**
3. Copie a **Connection String** (modo `URI`)
4. Cole no `.env` como `DATABASE_URL`

---

## ☁️ Deploy no Render

Configuração já declarada em `render.yaml`:

- **Build Command:** `npm install && npx prisma generate && npm run build`
- **Start Command:** `npx prisma migrate deploy && node dist/server.js`

Checklist de publicação da Fase 7.1 (cada passo é externo — requer autorização):

1. **Revisar o que vai para produção**: `git status`, `git diff` e a suíte verde
   (`npm test`, `npm run build`) no commit exato que será publicado.
2. **Revisar a migration** `prisma/migrations/20261211000000_add_automation_engine/migration.sql`
   (aditiva: 9 tabelas novas, sem `ALTER` em tabelas existentes) e decidir se o
   `migrate deploy` do start command pode rodar junto do deploy ou será manual.
3. **Conferir as variáveis no painel do Render**: `DATABASE_URL`, `JWT_SECRET`,
   `JWT_REFRESH_SECRET` (já existentes) e, para a Fase 7.1,
   `AUTOMATION_TICKER_SECRET` (≥16 caracteres) e `EXPO_ACCESS_TOKEN`.
   Os valores são digitados no painel (`sync: false` no `render.yaml`) —
   nunca no repositório, no chat ou em log.
4. **Publicar o serviço** (Manual Deploy do commit escolhido) e acompanhar o build.
5. **Conferir a migration aplicada**: log do start deve mostrar o `migrate deploy`
   sem erro; `GET /health` deve responder 200.
6. **Configurar o GitHub Actions**: secrets `AUTOMATION_TICKER_URL`
   (`https://<serviço>.onrender.com/api/v1/internal/automation/tick`) e
   `AUTOMATION_TICKER_SECRET` (o mesmo valor do passo 3), depois rodar o workflow
   manualmente (`workflow_dispatch`) e conferir o `HTTP 200` no resumo.
7. **Validar o motor em produção**: criar uma automação pelo app, forçar um ciclo
   com `workflow_dispatch` e conferir o histórico (`executed`, `eventsCreated`,
   `eventsErrors`, `pushAmbiguous`, `receiptsSynced`) no resumo do workflow.

---

## 📡 Endpoints da API

### Auth
| Método | Rota | Descrição |
|--------|------|-----------|
| POST | `/api/v1/auth/register` | Cadastro |
| POST | `/api/v1/auth/login` | Login |
| POST | `/api/v1/auth/refresh` | Renovar token |
| POST | `/api/v1/auth/logout` | Logout |
| GET | `/api/v1/auth/me` | Perfil |
| PUT | `/api/v1/auth/profile` | Atualizar perfil |
| PUT | `/api/v1/auth/settings` | Configurações |
| PUT | `/api/v1/auth/notifications` | Notificações |

### Dashboard
| Método | Rota | Descrição |
|--------|------|-----------|
| GET | `/api/v1/dashboard` | Dados do dashboard |

### Tarefas
| Método | Rota | Descrição |
|--------|------|-----------|
| GET | `/api/v1/tasks` | Listar tarefas |
| GET | `/api/v1/tasks/progress` | Progresso do dia |
| POST | `/api/v1/tasks` | Criar tarefa |
| PUT | `/api/v1/tasks/:id` | Atualizar tarefa |
| DELETE | `/api/v1/tasks/:id` | Deletar tarefa |

### Financeiro
| Método | Rota | Descrição |
|--------|------|-----------|
| GET | `/api/v1/financial/categories` | Categorias |
| POST | `/api/v1/financial/categories` | Criar categoria |
| GET | `/api/v1/financial/transactions` | Transações |
| POST | `/api/v1/financial/transactions` | Registrar transação |
| GET | `/api/v1/financial/summary?period=day\|week\|month` | Resumo |
| GET | `/api/v1/financial/daily-goal` | Meta Indrive do dia |
| PUT | `/api/v1/financial/daily-goal` | Atualizar meta |
| GET | `/api/v1/financial/suggestion?amount=200` | Sugestão divisão |

### Leads / CRM
| Método | Rota | Descrição |
|--------|------|-----------|
| GET | `/api/v1/leads` | Listar leads |
| POST | `/api/v1/leads` | Criar lead |
| PUT | `/api/v1/leads/:id` | Atualizar lead |
| DELETE | `/api/v1/leads/:id` | Deletar lead |

### Workana
| GET | `/api/v1/workana` | Listar propostas |
| GET | `/api/v1/workana/week-count` | Propostas da semana |
| POST | `/api/v1/workana` | Criar proposta |

### Projetos
| GET | `/api/v1/projects` | Listar projetos |
| POST | `/api/v1/projects` | Criar projeto |
| POST | `/api/v1/projects/:id/tasks` | Criar tarefa do projeto |

### Metas
| GET | `/api/v1/goals` | Listar metas |
| PUT | `/api/v1/goals/:id` | Atualizar progresso |

### Agenda
| GET | `/api/v1/schedule?dayOfWeek=1` | Blocos da semana |

### Conteúdo
| GET | `/api/v1/content?platform=instagram` | Conteúdos |

### Empregos
| GET | `/api/v1/jobs` | Vagas |

---

## 🤖 Fase 7.1 — Motor de Automações

Executa regras **no servidor**, sem depender do app Android aberto: quando um
gatilho dispara (agendamento, intervalo ou evento de domínio), o motor cria
tarefas, registra atividades e envia notificações push.

### Rotas (todas exigem JWT)

| Método | Rota | Descrição |
|--------|------|-----------|
| GET/POST | `/api/v1/automations` | Listar / criar automações |
| GET/PUT/DELETE | `/api/v1/automations/:id` | Detalhar / editar / excluir |
| PATCH | `/api/v1/automations/:id/active` | Ativar ou pausar |
| GET | `/api/v1/automation-executions` | Histórico paginado (filtros: `automationId`, `status`) |
| GET | `/api/v1/automation-executions/:id` | Detalhe com resultado por ação |
| POST | `/api/v1/automation-executions/:id/replay` | Reexecuta só ações pendentes (mesma `rootOccurrenceKey`) |
| PUT/DELETE | `/api/v1/devices/push-token` | Registrar / desativar token de push do aparelho |
| POST | `/api/v1/internal/automation/tick` | **Interno**: exige `x-automation-secret` + rate limit |

### Variáveis de ambiente (todas OPCIONAIS — só os nomes)

Nenhuma é obrigatória para o servidor subir. Sem `AUTOMATION_TICKER_SECRET` o
endpoint interno responde `503`; sem `EXPO_ACCESS_TOKEN` o push falha de forma
controlada sem derrubar as demais ações. **Nenhum valor é registrado em log.**

| Variável | Padrão | Função |
|----------|--------|--------|
| `AUTOMATION_TICKER_SECRET` | — (obrigatória p/ endpoint interno) | Segredo do ticker (mín. 16 caracteres) |
| `EXPO_ACCESS_TOKEN` | — | Token de acesso da Expo para push |
| `AUTOMATION_MAX_ACTIVE_AUTOMATIONS` | `50` | Automações ativas por usuário |
| `AUTOMATION_MAX_EXECUTIONS_PER_DAY` | `200` | Execuções/dia por usuário (dia civil SP) |
| `AUTOMATION_RETENTION_DAYS` | `90` | Retenção do histórico de execuções/efeitos |
| `AUTOMATION_TICKER_INTERVAL_MS` | `60000` | Intervalo do ticker interno do processo |
| `AUTOMATION_TICKER_BATCH_SIZE` | `25` | Lote por passada do ticker |
| `AUTOMATION_EVENT_BATCH_SIZE` | `25` | Lote do poller de eventos de domínio |
| `AUTOMATION_ORPHAN_TIMEOUT_MS` | `300000` | RUNNING além disso vira órfão e é recuperado |
| `AUTOMATION_PUSH_AMBIGUOUS_TIMEOUT_MS` | `600000` | SENDING além disso vira AMBIGUOUS (não reenvia) |
| `AUTOMATION_PUSH_TIMEOUT_MS` | `10000` | Timeout das chamadas HTTP à Expo (envio e receipts) |
| `AUTOMATION_RETRY_BASE_DELAY_MS` | `60000` | Base do backoff exponencial entre tentativas |
| `EXPO_PUSH_URL` / `EXPO_RECEIPTS_URL` | URLs oficiais da Expo | Endpoints de envio e de receipts |

O workflow `.github/workflows/automation-ticker.yml` usa os secrets
`AUTOMATION_TICKER_URL` e `AUTOMATION_TICKER_SECRET` do repositório.

### Garantias e limites

- **Idempotência por ação**: `effectKey = automationId:rootOccurrenceKey:actionId`.
  Efeitos locais (tarefa/atividade) são gravados na mesma transação do registro
  de efeito — retry e replay nunca repetem um efeito já concluído.
- **Claim atômico** `PENDING → RUNNING`: dois tickers concorrentes não executam a
  mesma ocorrência. Órfãos (`RUNNING` após crash) voltam para retry ou `FAILED`.
- **Push**: `SENT` significa apenas *enviado à Expo*, **não entregue**. Entrega só
  é confirmada via receipt (`DELIVERED`). Token inválido (`DeviceNotRegistered`)
  é desativado. Erro de rede no envio vira `AMBIGUOUS` e **não** é reenviado
  (evita notificação duplicada). As chamadas à Expo têm timeout
  (`AUTOMATION_PUSH_TIMEOUT_MS`), para que uma conexão travada não segure o tick.
- **Manutenção a cada ciclo**: o próprio tick (1) marca `SENDING` antigo como
  `AMBIGUOUS`, (2) consulta os receipts da Expo (`SENT → DELIVERED/FAILED`) e
  (3) remove histórico além de `AUTOMATION_RETENTION_DAYS`, em lotes pequenos e
  sequenciais. Cada etapa é isolada: uma falha não impede as demais.
- **Cota não paralisa o motor**: se um usuário esgota as 200 execuções/dia, a
  ocorrência agendada é descartada (`quotaSkipped` no resumo do tick) e o
  `nextRunAt` **avança mesmo assim** — o schedule não fica permanentemente
  vencido nem bloqueia os demais usuários. Falhas de um schedule/execução são
  isoladas e contadas em `errors`, sem abortar o lote.
- **Isolamento**: toda leitura/escrita usa o `userId` do token; objeto de outro
  usuário é indistinguível de inexistente (`404`).
- **Sem ações financeiras** nesta fase: apenas tarefas, atividades e push.

### ⚠️ Pontualidade em infraestrutura gratuita

As automações **não são um relógio de precisão**. O disparo depende de dois
aceleradores que coexistem (o claim atômico evita duplicidade):

1. **Ticker no processo web** (padrão a cada 60 s) — só roda enquanto o servidor
   estiver acordado; em plano gratuito o servidor pode dormir por inatividade.
2. **GitHub Actions** chamando o endpoint interno — o cron mínimo é de 5 minutos
   e o GitHub **pode atrasar** o disparo em vários minutos sob carga.

Na prática, uma automação agendada pode rodar **alguns minutos depois** do horário
configurado. O banco (`nextRunAt`) é a fonte de verdade do agendamento; ao acordar,
o motor faz catch-up das ocorrências vencidas. Esse catch-up é disparado **sem
bloquear o boot**: o `listen()` não fica refém de um ciclo lento.

### Migração

A migration aditiva `20261211000000_add_automation_engine` cria as tabelas do motor
(sem `ALTER` em tabelas preexistentes). Deve ser aplicada pelo operador com
`npm run db:migrate:prod` no ambiente alvo — **não foi aplicada nesta etapa**.

> ⚠️ O `startCommand` do `render.yaml` é `npx prisma migrate deploy && node dist/server.js`:
> **publicar o serviço aplica a migration**. Se a aplicação da migration precisa
> ser um passo separado e autorizado, comente o `migrate deploy` do start command,
> publique, e rode `npx prisma migrate deploy` manualmente só depois da autorização.

### 🔎 Revisão final (hardening) — os seis achados corrigidos

Correções feitas na revisão final da Fase 7.1, cada uma com teste que falhou
antes da mudança (RED → GREEN) e suíte completa verde:

| Achado | Correção |
|--------|----------|
| Agendamento podia apontar para o **gatilho errado** (o `include` de triggers não tem ordem garantida e todos nascem no mesmo `createdAt`) | Os gatilhos são criados um a um e o `id` de cada um é capturado na hora: o vínculo schedule → trigger é por **posição do payload**, não por posição do array devolvido pelo Prisma |
| Condição padrão do editor vinha **pré-preenchida** (`event.type` com valor vazio) e resultava em `SKIPPED` silencioso em gatilhos de agendamento | A condição nasce com o campo **vazio**; o `validate()` exige o preenchimento antes de salvar (o exemplo ficou no placeholder) |
| Filtro `status` do histórico aceitava qualquer texto (`z.string()`) | Catálogo fechado (`AUTOMATION_EXECUTION_STATUSES`): status desconhecido vira **400**, e não lista vazia silenciosa |
| `occurrenceKey` de replay usava timestamp em ms (dois replays no mesmo milissegundo colidiam) | `replay:<rootOccurrenceKey>:<uuid>` — a **mesma** `rootOccurrenceKey` (idempotência dos efeitos) com ocorrência sempre distinta |
| Poller de eventos engolia o erro em `catch {}` | O erro é **contado**, registrado no resumo (`lastError`) e entregue ao logger; o resumo do tick expõe `eventsErrors`, `eventsDuplicates` e `eventsLastError` |
| Recuperação de órfãos gravava o desfecho sem **fencing** (um finish tardio sobrescrevia a recuperação) | `complete`/`scheduleRetry` só gravam se a linha ainda estiver `RUNNING` **na tentativa reivindicada** (`attempt` como token de fencing) |

Consequências para o app:

- `GET /api/v1/automation-executions/:id` e a listagem devolvem, em cada ação de
  push, o campo **`pushStatus`** com o status real do efeito
  (`SENDING`/`SENT`/`DELIVERED`/`FAILED`/`AMBIGUOUS`). O `status` da ação continua
  sendo o resultado da ação (`SUCCESS` quando a Expo **aceita** o envio).
  A tela de detalhe usa o `pushStatus` — antes ela comparava `execution.status`
  com `'SENT'`, o que nunca é verdade (é status do efeito, não da execução).

### 🧱 Hardening de publicação (retenção e workflow)

- **Retenção**: `deleteExpired` só remove execuções **terminais** (`SUCCESS`, `FAILED`,
  `SKIPPED`, `CANCELLED`) mais antigas que `AUTOMATION_RETENTION_DAYS`. Execuções
  `PENDING` (inclusive retry agendado) e `RUNNING` nunca expiram. Um efeito de
  idempotência só é removido quando era candidato por uma execução expirada **e**
  nenhuma execução restante (por exemplo, um replay recente) referencia o mesmo
  `effectKey` — assim um replay nunca repete uma ação já aplicada.
- **Índice de retenção**: a migration aditiva
  `20261213000000_add_automation_retention_index` cria `(status, createdAt)` em
  `automation_executions`, porque a retenção roda a cada tick com exatamente esse
  filtro (o índice `(status, nextAttemptAt)` existente não atende essa consulta).
- **GitHub Actions**: falha de transporte ou HTTP ≠ 200 encerra o job com `exit 1` e
  anotação `::error::` (o segredo nunca é impresso). Sem secrets configurados, o job
  apenas registra um warning e não executa o ciclo.

---

## 🏥 Health Check

```
GET /health
```

---

## 🔐 Credenciais do Seed

```
Email: alex@north.app
Senha: north2024
```

---

## 📁 Estrutura

```
src/
├── app/           # Configuração do Fastify
├── config/        # Variáveis de ambiente
├── controllers/   # Handlers das rotas
├── routes/        # Definição das rotas
├── services/      # Regras de negócio
├── repositories/  # Acesso ao banco
├── middlewares/   # Auth, erros
├── lib/           # Prisma client
├── types/         # Tipagens
└── server.ts      # Entry point

prisma/
├── schema.prisma  # Schema do banco
└── seed.ts        # Dados iniciais
```
