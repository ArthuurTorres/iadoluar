# Backup — Arquitetura Pré-Híbrida (Somente Gatilhos Determinísticos)

Este documento registra exatamente como o atendimento funcionava **antes** da ativação do **Modo Híbrido (Gatilhos Determinísticos + Tool Calling nativo na LLM)**, para permitir consulta ou reversão imediata caso necessário.

## Ponto de restauração exato

- **Commit Git (antes do modo híbrido):** `69d9b92` (`fix(orchestrator): parse natural date changes, fix lotacao typo and accept suggested alternative dates`)
- **Backup em disco na VPS:** `~/ia-sdr-pousada/.backup-pre-hybrid-20261128/`
- **Kill-switch imediato (sem reverter código):**
  Adicione no `.env` da VPS e reinicie o container:
  ```env
  ENABLE_LLM_TOOLS=false
  ```
  Com `ENABLE_LLM_TOOLS=false`, o sistema volta **100% ao comportamento anterior** (`callLLM` texto puro, sem enviar `tools` para a OpenAI).

## Como funcionava antes (`69d9b92`)

1. **Ordem de processamento em `src/orchestrator.js`:**
   - Handoff humano ativo (`shouldSilence`) → IA fica silenciosa.
   - Pedido explícito de atendente (`REQUEST_HUMAN_PATTERN`) → dispara `triggerHandoff`.
   - Extração determinística de datas (`extractDates`, `shortRangeInput`, `altDateAccepted`), hóspedes (`extractGuestsFromText`) e suíte (`detectRoomMention`) gravados em `conversation_state` (SQLite).
   - Gate da região (`regionAsked`) antes da disponibilidade.
   - Cotação determinística (`detectQuoteRequest`) via `pricing.js` (somente com vaga confirmada).
   - Fechamento pós-cotação (`quoteIsPresented` + `EXPLICIT_RESERVE_PATTERN` / `QUOTE_APPROVAL_PATTERN`) → resumo + `triggerHandoff`.
   - Consulta de disponibilidade (`isAvailabilityIntent`) → `checkAvailability` na HospedInn + `findAlternativeDates` quando lotado.
   - **Caminho final (LLM):** qualquer mensagem que não caísse nas regras acima ia para `callLLM(messages)` **sem ferramentas** (apenas texto), seguido de filtros pós-resposta (bloqueio de promessa vazia, bloqueio de placeholder `[valor]`, bloqueio de preço/vaga não verificados).

## Como reverter completamente (se desejar)

### Opção 1 — Desligar só as tools (mais rápido, 5 segundos)
```bash
ssh root@85.31.60.226 'cd ~/ia-sdr-pousada && echo "ENABLE_LLM_TOOLS=false" >> .env && docker compose restart'
```

### Opção 2 — Restaurar arquivo exato da VPS pelo backup
```bash
ssh root@85.31.60.226 'cd ~/ia-sdr-pousada && cp .backup-pre-hybrid-20261128/orchestrator.js src/orchestrator.js && docker compose restart'
```

### Opção 3 — Reverter no Git local
```bash
git checkout 69d9b92 -- src/orchestrator.js
```
