'use strict';

/**
 * Detecção e controle de idioma (Português / Espanhol) para atendimento bilíngue.
 * Mantém exatamente o mesmo prompt e jornada comercial — apenas adapta o idioma da fala.
 */

const SPANISH_EXCLUSIVE_CHARS = /[¿¡ñÑ]/;

// Palavras/expressões fortemente características do espanhol (raríssimas ou inexistentes em PT)
const SPANISH_STRONG_WORDS = [
  /\bhola\b/i,
  /\bbuenos\s+d[ií]as\b/i,
  /\bbuenas\s+noches\b/i,
  /\bmuchas\s+gracias\b/i,
  /\bquisiera\b/i,
  /\bquisi[eé]ramos\b/i,
  /\bnecesito\b/i,
  /\bnecesitamos\b/i,
  /\bdisponibilidad\b/i,
  /\bhabitaci[oó]n(?:es)?\b/i,
  /\bhospedaje\b/i,
  /\balojamiento\b/i,
  /\bnoches?\b/i,
  /\bni[nñ][oa]s?\b/i,
  /\bpareja\b/i,
  /\bcu[aá]nt[oa]s?\b/i,
  /\bprecio[s]?\b/i,
  /\bdesayuno\b/i,
  /\bmascotas?\b/i,
  /\bperro[s]?\b/i,
  /\bestacionamiento\b/i,
  /\bfechas?\b/i,
  /\benero\b/i,
  /\bfebrero\b/i,
  /\bmarzo\b/i,
  /\bmayo\b/i,
  /\bjunio\b/i,
  /\bjulio\b/i,
  /\bseptiembre\b/i,
  /\boctubre\b/i,
  /\bnoviembre\b/i,
  /\bdiciembre\b/i,
  /\bplaya\b/i,
  /\bposada\b/i,
  /\bespa[nñ]ol\b/i,
  /\bcastellano\b/i,
  /\btienen\b/i,
  /\btienes\b/i,
  /\bpodr[ií]a(?:mos)?\b/i,
  /\bquer[ií]a(?:mos)?\b/i,
  /\bestoy\s+buscando\b/i,
  /\bestamos\s+buscando\b/i,
  /\bviajamos\b/i,
  /\bllegada\b/i,
  /\bsalida\b/i,
  /\bd[oó]nde\b/i,
  /\bpersonas?\b/i,
  /\ba[nñ]os\b/i,
  /\bhijos?\b/i,
  /\bchicos?\b/i,
  /\bhay\s+(?:lugar|disponib|habitaci|vaga)/i,
  /\bme\s+gustar[ií]a\b/i,
  /\bpor\s+noche\b/i,
];

// Palavras fortemente características do português (para evitar falso positivo em PT)
const PORTUGUESE_STRONG_WORDS = [
  /\bol[aá]\b/i,
  /\boi\b/i,
  /\bvoc[eê]s?\b/i,
  /\bn[aã]o\b/i,
  /\bdi[aá]rias?\b/i,
  /\bcrian[cç]as?\b/i,
  /\bjaneiro\b/i,
  /\bfevereiro\b/i,
  /\bmar[cç]o\b/i,
  /\bdezembro\b/i,
  /\boutubro\b/i,
  /\bnovembro\b/i,
  /\bsetembro\b/i,
  /\bobrigad[oa]\b/i,
  /\bgostaria\b/i,
  /\bquero\b/i,
  /\bpreciso\b/i,
  /\bcaf[eé]\s+da\s+manh[aã]\b/i,
  /\bpousada\b/i,
  /\bquartos?\b/i,
  /\bh[oó]spedes?\b/i,
  /\bpessoas?\b/i,
  /\bsu[ií]tes?\b/i,
  /\bdisponibilidade\b/i,
  /\btudo\s+bem\b/i,
  /\bbom\s+dia\b/i,
  /\bboa\s+tarde\b/i,
  /\bboa\s+noite\b/i,
];

function detectSpanish(text) {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (trimmed.length < 2) return false;

  let esScore = 0;
  let ptScore = 0;

  if (SPANISH_EXCLUSIVE_CHARS.test(trimmed)) esScore += 2;
  for (const re of SPANISH_STRONG_WORDS) {
    if (re.test(trimmed)) esScore += 1;
  }
  for (const re of PORTUGUESE_STRONG_WORDS) {
    if (re.test(trimmed)) ptScore += 1;
  }

  return esScore >= 1 && esScore > ptScore;
}

/**
 * Interpreta a resposta do hóspede à pergunta de idioma ("español" ou "portugués").
 * Retorna 'es', 'pt' ou null se ambíguo/não mencionou idioma.
 */
function parseLanguageChoice(text) {
  if (!text || typeof text !== 'string') return null;
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  const wantsEs = /\b(?:espanol|espanhol|castellano|es)\b/.test(norm) ||
    /(?:em|en)\s+espan(?:ol|hol)/.test(norm);
  const wantsPt = /\b(?:portugues|portuguese|pt|brasil|brasileiro|br)\b/.test(norm) ||
    /(?:em|en)\s+portugues/.test(norm);

  if (wantsEs && !wantsPt) return 'es';
  if (wantsPt && !wantsEs) return 'pt';
  return null;
}

/**
 * Detecta pedido explícito de troca de idioma no meio da conversa.
 */
function detectExplicitLanguageSwitch(text) {
  if (!text || typeof text !== 'string') return null;
  const norm = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

  if (/(?:falar|fala|continuar|seguir|prefiro|prefiero|hablar|hablemos|en|em)\s+(?:em\s+|en\s+)?(?:espanol|espanhol|castellano)\b/.test(norm)) {
    return 'es';
  }
  if (/(?:falar|fala|continuar|seguir|prefiro|prefiero|hablar|hablemos|en|em)\s+(?:em\s+|en\s+)?portugues\b/.test(norm)) {
    return 'pt';
  }
  return null;
}

/**
 * Pergunta bilíngue calorosa quando detectamos espanhol pela primeira vez.
 */
function buildLanguageQuestion() {
  return (
    '¡Hola! Qué gusto recibirte en *Casarão do Luar* en Cabo Frio 🏡✨\n\n' +
    'Antes de continuar, ¿preferís seguir la atención en *español* o en *portugués*?\n' +
    '_(Você prefere continuar o atendimento em *português* ou em *espanhol*?)_'
  );
}

/**
 * Diretiva de sistema injetada no LLM quando o idioma confirmado é espanhol.
 * Mantém EXATAMENTE o mesmo prompt e jornada comercial — muda apenas o idioma da fala.
 */
function buildLanguageSystemDirective(lang) {
  if (lang !== 'es') return null;
  return [
    '🌐 IDIOMA DE ATENDIMENTO CONFIRMADO: ESPANHOL (ES)',
    '- O hóspede escolheu ser atendido em ESPANHOL.',
    '- Siga EXATAMENTE o mesmo prompt, regras comerciais, políticas, tarifas, suítes e jornada de vendas definidos acima — NÃO altere nenhuma regra de negócio.',
    '- Escreva 100% das suas respostas em ESPANHOL natural, caloroso e claro.',
    '- Mantenha os nomes próprios das suítes (ex.: Suíte Siqueira, Suíte Foguete, Suíte Forte, etc.), o endereço da pousada e os valores em Reais (ex.: R$ 1.200,00).',
    '- Ao chamar ferramentas (check_availability, calculate_quote, etc.), use os mesmos argumentos padrão; ao apresentar os resultados ao hóspede, comunique tudo em espanhol.',
  ].join('\n');
}

module.exports = {
  detectSpanish,
  parseLanguageChoice,
  detectExplicitLanguageSwitch,
  buildLanguageQuestion,
  buildLanguageSystemDirective,
};
