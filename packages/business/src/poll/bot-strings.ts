export type PollBotStrings = {
  vote: string
  polls: string
  votingStarted: string
  votingIsOver: string
  votingStartsSoon: string
  voteRegistered: string
  noOpenPolls: string
}

const FALLBACK_LOCALE = "en"
const LOCALE_SEPARATOR = /[-_]/

const POLL_BOT_STRINGS: Record<string, PollBotStrings> = {
  en: {
    vote: "Vote",
    polls: "Polls",
    votingStarted: "Voting started",
    votingIsOver: "Voting is over",
    votingStartsSoon: "Voting starts soon",
    voteRegistered: "Your vote was successfully registered.",
    noOpenPolls: "No polls are open right now.",
  },
  vi: {
    vote: "Bình chọn",
    polls: "Cuộc bình chọn",
    votingStarted: "Đã bắt đầu bình chọn",
    votingIsOver: "Bình chọn đã kết thúc",
    votingStartsSoon: "Sắp bắt đầu bình chọn",
    voteRegistered: "Phiếu bình chọn của bạn đã được ghi nhận.",
    noOpenPolls: "Hiện không có cuộc bình chọn nào đang mở.",
  },
}

const baseLanguage = (locale: string): string =>
  locale.split(LOCALE_SEPARATOR)[0]?.toLowerCase() ?? ""

/**
 * Exact locale first, then any catalogue entry sharing the base language
 * (`pt-BR` -> `pt-PT` if `pt-BR` were missing), then English.
 */
export function getPollBotStrings(language: string): PollBotStrings {
  const exact = POLL_BOT_STRINGS[language]
  if (exact) {
    return exact
  }
  const base = baseLanguage(language)
  const sameLanguageKey = Object.keys(POLL_BOT_STRINGS).find(
    (key) => baseLanguage(key) === base,
  )
  return (
    (sameLanguageKey ? POLL_BOT_STRINGS[sameLanguageKey] : undefined) ??
    (POLL_BOT_STRINGS[FALLBACK_LOCALE] as PollBotStrings)
  )
}
