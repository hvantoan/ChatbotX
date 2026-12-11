/**
 * The 35 commits `v2.2.0..main` at the time the auto-release rule was written
 * (2026-12-11), newest first — `git log --oneline v2.2.0..main`, with the shas
 * abbreviated to 7 characters (the length a changelog bullet renders).
 *
 * Copied verbatim on purpose: the resolver's behaviour on the real release
 * history is the thing these tests pin down, so the fixture must not be a
 * paraphrase. Regenerate with `git log --oneline v2.2.0..main`.
 */
/** `type(scope)!:` at the start of a conventional subject. */
const CONVENTIONAL_TYPE_PATTERN = /^([a-z]+)(?:\([^)]+\))?!?:/

export const HISTORY_SINCE_V2_2_0 = [
  {
    sha: "c2201e4",
    subject:
      "feat(worker): retry each AI provider 3x with 5s/30s/90s backoff before failover (CB-77) (#62)",
  },
  {
    sha: "b931a8c",
    subject:
      "feat(worker): repair recoverable rich-response JSON without resurrecting truncated actions (#61)",
  },
  {
    sha: "548b816",
    subject:
      "feat(ai): add per-provider 15s/30s timeouts, side-effect barrier and AI provider hints (CB-80) (#60)",
  },
  {
    sha: "97e4455",
    subject:
      "feat(ai-pause): redesign the settings page around when the AI may reply (#59)",
  },
  {
    sha: "5dd7292",
    subject:
      "fix(inbox): raise conversation list text contrast to WCAG AA (#58)",
  },
  {
    sha: "77e93f7",
    subject:
      "fix(ui): stop select box options being cut off and thin the focus ring (#57)",
  },
  {
    sha: "7438707",
    subject:
      "feat(legal): add public /terms and /privacy pages for platform registration (#56)",
  },
  {
    sha: "3df335f",
    subject:
      "feat(license)!: remove enterprise license verification and keys (#55)",
  },
  {
    sha: "cab3447",
    subject:
      "feat(ai-pause): add workspace, channel and kill-switch settings UI (CB-72) (#54)",
  },
  {
    sha: "ec547c1",
    subject:
      "feat(ai-pause): inbox badge, pause menu, AI draft panel and kill-switch banner (CB-71) (#53)",
  },
  {
    sha: "99a67a5",
    subject:
      "feat(worker): enforce AI pause, draft instead of replying, and resume on time (CB-70) (#52)",
  },
  {
    sha: "9cf0e1f",
    subject:
      "feat(ai-pause): resolve AI pause state and expose the public API (CB-69) (#51)",
  },
  {
    sha: "ec7f9cf",
    subject:
      "feat(license)!: enable enterprise on a self-signed license without vendor call-home (#50)",
  },
  {
    sha: "fec8bfa",
    subject:
      "feat(database): add AI pause state, settings and draft tables (CB-68) (#46)",
  },
  {
    sha: "8578363",
    subject:
      "fix(agents): format rule frontmatter globs as comma-separated strings (#47)",
  },
  {
    sha: "bfe31c0",
    subject:
      "feat(members): create a member account directly from the invite dialog (CB-45) (#45)",
  },
  {
    sha: "100516d",
    subject:
      "feat(worker): layer the master agent context and mark untrusted tool results (#44)",
  },
  {
    sha: "a99d9df",
    subject:
      "fix(builder): use autocomplete for model, provider and connection pickers (#43)",
  },
  {
    sha: "637da7b",
    subject:
      "fix(ai): lower embedding similarity threshold for Vietnamese knowledge (CB-49) (#42)",
  },
  {
    sha: "16765cb",
    subject:
      "fix(infas): pass NEXT_PUBLIC_STORAGE_URL to builder and worker (CB-48) (#41)",
  },
  {
    sha: "248d11a",
    subject:
      "fix(ai-files): accept an enabled OpenAI-compatible embedding provider (CB-47) (#40)",
  },
  {
    sha: "0ee0343",
    subject:
      "fix(builder): keep workspace-member dialogs inside the viewport (CB-44) (#39)",
  },
  {
    sha: "efd9f4e",
    subject:
      "fix(zalo-personal): refresh contact name and avatar on sync (CB-43) (#38)",
  },
  {
    sha: "4f73b12",
    subject:
      "feat(zalo-personal): list a group's members from the gateway (CB-17) (#37)",
  },
  {
    sha: "135ad4a",
    subject:
      "feat(master-agent): history sheet + 2-5 line composer sending on Enter (CB-39) (#36)",
  },
  {
    sha: "4d7fb7b",
    subject:
      "feat(master-agent): rebuild the chat popup with AI Elements markdown (CB-37) (#35)",
  },
  {
    sha: "f473160",
    subject: "chore(deps): bump typescript from 5.9.3 to 7.0.2 (#17)",
  },
  {
    sha: "6ebeb66",
    subject: "chore(deps): bump @types/node from 24.19.4 to 26.6.11 (#31)",
  },
  {
    sha: "7c3c718",
    subject:
      "chore(ci): bump rharkor/caching-for-turbo from 2.5.2 to 2.5.4 (#30)",
  },
  {
    sha: "a261ba3",
    subject:
      "feat(master-agent): store every turn's trace in MasterAgentTurnTrace (CB-36) (#34)",
  },
  {
    sha: "b56b28c",
    subject:
      "fix(zalo-personal): show messages the owner sends from another device (CB-41) (#33)",
  },
  {
    sha: "68f6d46",
    subject:
      "feat(zalo-personal): import every group on sync, not only groups with messages (CB-42) (#32)",
  },
  {
    sha: "7a3bd47",
    subject:
      "feat(ui): unify thin themed scrollbars across the app (CB-34) (#29)",
  },
  {
    sha: "95ccf03",
    subject: "fix(infra): apply rustfs bucket cors from filesystem-init (#28)",
  },
  {
    sha: "ebe544d",
    subject:
      "feat(master-agent): validate call_tool arguments against the catalog schema (#27)",
  },
]

/** Types of the fixture above, for the assertions that count them. */
export function countTypes(commits) {
  const counts = { feat: 0, fix: 0, chore: 0 }
  for (const commit of commits) {
    const type = CONVENTIONAL_TYPE_PATTERN.exec(commit.subject)?.[1]
    if (type && type in counts) {
      counts[type] += 1
    }
  }
  return counts
}
