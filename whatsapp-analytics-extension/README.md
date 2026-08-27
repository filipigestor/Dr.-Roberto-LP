# WhatsApp Atendimento Analytics (KeS)

Extensão do Chrome que analisa as conversas do **WhatsApp Web** com inteligência artificial — lendo **mensagens de texto e áudios** (transcritos automaticamente) — e consolida métricas de atendimento comercial:

- **Leads novos** que chegaram no período (ex.: "chegaram no dia");
- Quem **recebeu orçamento**;
- Quem **agendou** (e se agendou dentro do período);
- Quem **compareceu**;
- Quem **comprou/fechou** (com valor negociado, quando mencionado);
- **Status do funil** de cada conversa (sem resposta, em conversa, orçamento enviado, agendado, compareceu, vendido, perdido) e **motivo de perda**;
- **Nota de qualidade do atendimento** (0–10) com pontos de melhoria;
- **Público de origem do anúncio** (1 a 5), identificado pelo número na mensagem automática que o lead envia — com relatório de leads, agendamentos e vendas **por público**, para saber qual segmentação rende mais resultado.

Tudo fica visível num **painel lateral** ao lado do WhatsApp Web, com funil de conversão, tabela por público e **exportação em CSV**.

---

## Instalação

1. Baixe/clone esta pasta (`whatsapp-analytics-extension`) para o computador.
2. No Chrome, abra `chrome://extensions`.
3. Ative o **Modo do desenvolvedor** (canto superior direito).
4. Clique em **Carregar sem compactação** e selecione a pasta `whatsapp-analytics-extension`.
5. O ícone verde da extensão aparece na barra do Chrome.

## Configuração (obrigatória antes do 1º uso)

Clique com o botão direito no ícone da extensão → **Opções** (ou ⚙️ no painel):

1. **Chave da Claude API (Anthropic)** — usada para analisar as conversas. Crie em [console.anthropic.com](https://console.anthropic.com).
2. **Chave da OpenAI** — usada para **transcrever os áudios** (Whisper). Crie em [platform.openai.com](https://platform.openai.com). Se preferir, dá para usar a OpenAI também na análise (selecione o provedor).
3. **Contexto do negócio** — descreva o cliente (ex.: clínica do Dr. Roberto, o que conta como agendamento, o que conta como venda, ticket médio). Quanto mais contexto, mais precisa a classificação.
4. **Públicos 1–5** — descreva o que cada número da mensagem automática representa (qual anúncio/segmentação). A extensão identifica o número na primeira mensagem do lead e cruza com essa legenda.

## Como usar

1. Abra o **WhatsApp Web** ([web.whatsapp.com](https://web.whatsapp.com)) e espere a lista de conversas carregar.
2. Clique no ícone da extensão → o **painel lateral** abre.
3. Escolha o **período** (hoje, ontem, 7 dias, 30 dias ou personalizado) e o **máximo de conversas** a varrer.
4. Deixe marcado **Transcrever áudios** para que os áudios entrem na análise.
5. Clique em **▶ Iniciar análise** e deixe a aba do WhatsApp Web **visível e em primeiro plano** — a extensão vai abrir conversa por conversa, carregar o histórico do período, capturar os áudios e enviar cada conversa para a IA.
6. Acompanhe o progresso no painel; os cartões de métricas, o funil e a tabela por público atualizam conforme as conversas são concluídas.
7. Use **⬇ CSV** para exportar tudo para planilha.

### Reanálise inteligente

Cada conversa é identificada pelo conteúdo: se você rodar de novo e a conversa não mudou, a análise anterior é reaproveitada (sem custo novo de API). Se chegaram mensagens novas, ela é reanalisada.

## Como funciona por dentro

| Etapa | Onde roda | O que faz |
|---|---|---|
| Varredura | `content/scraper.js` (na página do WhatsApp Web) | Percorre a lista de conversas, abre cada uma, rola o histórico até cobrir o período, extrai texto/data/direção de cada mensagem e captura os áudios (dá play mudo para o WhatsApp carregar o arquivo e baixa o blob) |
| Transcrição | `background/service-worker.js` | Envia cada áudio para a OpenAI (`gpt-4o-mini-transcribe`, com `whisper-1` de plano B) |
| Análise | `background/service-worker.js` | Monta a transcrição completa da conversa e pede ao Claude (`claude-opus-5`) um JSON com todas as métricas; o número do público também é detectado por regra determinística na 1ª mensagem do lead |
| Dashboard | `panel/` | Consolida os JSONs salvos em métricas, funil e tabela por público; exporta CSV |

Os resultados ficam salvos localmente no navegador (`chrome.storage.local`). As chaves de API ficam em `chrome.storage.sync` e **só são enviadas para as APIs da Anthropic e da OpenAI** — nenhum outro servidor recebe dados.

## Limitações e avisos importantes

- **DOM do WhatsApp Web muda com frequência.** Se a varredura parar de encontrar conversas/mensagens após uma atualização do WhatsApp, os seletores estão centralizados no topo de `content/scraper.js` (objeto `SELECTORS`) — basta acrescentar o seletor novo na lista correspondente.
- **Áudios**: o WhatsApp só disponibiliza o arquivo do áudio depois do "play". A extensão dá play **sem som** e pausa em seguida; áudios muito antigos que precisem ser baixados do celular podem falhar (ficam marcados como "[áudio não capturado]").
- **Mantenha a aba do WhatsApp visível** durante a varredura — em segundo plano o Chrome desacelera timers e a captura fica lenta ou falha.
- **Custo de API**: cada conversa analisada consome tokens (Claude) e minutos de áudio (Whisper). Comece com poucas conversas para calibrar o custo.
- **Automação sobre o WhatsApp Web** não é oficialmente suportada pelo WhatsApp. Use com conta própria da empresa, com moderação (a varredura é sequencial e lenta de propósito) e por sua conta e risco. Para volume alto/uso contínuo, o caminho oficial é a **WhatsApp Business API** (Cloud API), que entrega as mensagens e mídias por webhook sem depender de leitura de tela.
- **Privacidade/LGPD**: as conversas contêm dados pessoais de clientes. As transcrições e análises são processadas pelas APIs configuradas — garanta que isso está coberto pela política de privacidade do negócio.
