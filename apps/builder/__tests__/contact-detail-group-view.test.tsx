// @vitest-environment jsdom

import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import type { GetContactResponse } from "@/features/contacts/schema/query"

const translate = (key: string) => key
vi.mock("next-intl", () => ({
  useTranslations: () => translate,
}))

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

vi.mock("@/hooks/routing", () => ({
  useWorkspaceId: () => "ws-1",
}))

const chatStoreState = {
  conversations: [
    {
      id: "conv-1",
      contact: {
        id: "contact-1",
        firstName: "Nhóm K1",
        lastName: null,
        email: null,
        phoneNumber: null,
        gender: null,
        timezone: null,
      },
      contactInboxes: [
        {
          id: "ci-1",
          inboxId: "inbox-1",
          channel: "zalo_personal",
          sourceId: "group:6702401504620226819",
          sourceUserId: null,
          sourceUsername: null,
          language: "vi",
        },
      ],
    },
  ],
  updateContact: vi.fn(),
}

vi.mock("@/features/chat/store/chat-store-provider", () => ({
  useChatStore: (selector: (state: typeof chatStoreState) => unknown) =>
    selector(chatStoreState),
}))

vi.mock(
  "@/features/integration-whatsapp/calling/voip/use-outbound-call-mode",
  () => ({
    useOutboundCallMode: () => ({
      data: undefined,
      isError: false,
      error: null,
    }),
  }),
)
vi.mock(
  "@/features/integration-whatsapp/calling/voip/whatsapp-voip-call-context",
  () => ({
    useOptionalWhatsappVoipCallContext: () => null,
  }),
)
vi.mock(
  "@/features/integration-whatsapp/calling/request-call-permission-dialog",
  () => ({
    RequestCallPermissionDialog: (props: { children: React.ReactNode }) =>
      props.children,
  }),
)
vi.mock(
  "@/features/integration-whatsapp/calling/voip/use-whatsapp-call-starter",
  () => ({
    useWhatsappCallStarter: () => ({
      voipCallContext: null,
      isResolvingMode: false,
      isVoipMode: false,
      canDialDirectly: false,
      isDialing: false,
      handleClick: vi.fn(),
      dialogs: null,
    }),
  }),
)

vi.mock("@/features/contacts/utils", () => ({
  useAvatarUrl: () => undefined,
}))

vi.mock("@/features/custom-fields/contact-custom-field-manage", () => ({
  ContactCustomFieldManage: () => (
    <button data-testid="add-custom-field" type="button">
      add
    </button>
  ),
}))

vi.mock("@/features/contacts/reset-contact-custom-fields-dialog", () => ({
  ResetContactCustomFieldsDialog: () => (
    <button data-testid="reset-custom-fields" type="button">
      reset
    </button>
  ),
}))

vi.mock("@/features/contacts/edit-contact-field", () => ({
  EditContactField: () => null,
}))

const { ContactDetail } = await import("@/features/contacts/contact-detail")

const baseContact = {
  id: "contact-1",
  fullName: "Nhóm K1",
  firstName: "Nhóm K1",
  lastName: null,
  email: null,
  phoneNumber: null,
  gender: null,
  timezone: null,
  tags: [],
  customFields: [],
} as unknown as GetContactResponse

describe("ContactDetail — group vs contact view & collapsible details", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    container = document.createElement("div")
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
  })

  test("renders only group metadata and hides personal/custom fields for groups", () => {
    act(() => {
      root.render(
        <ContactDetail
          activeConversationId="conv-1"
          contact={baseContact}
          groupInfo={{
            groupId: "6702401504620226819",
            totalMember: 48,
            membershipStatus: "active",
            syncedAt: "2026-12-27T12:00:00Z",
          }}
          isGroup
        />,
      )
    })

    expect(container.textContent).toContain("messages.groupDetailsSection")
    expect(container.textContent).toContain(
      "fields.zalo_personal.groupInfo.groupId",
    )
    expect(container.textContent).toContain("6702401504620226819")
    expect(container.textContent).toContain(
      "fields.zalo_personal.groupInfo.conversationId",
    )
    expect(container.textContent).toContain(
      "fields.zalo_personal.groupInfo.memberCountValue",
    )
    expect(container.textContent).toContain(
      "fields.zalo_personal.groupInfo.statusActive",
    )
    expect(container.textContent).not.toContain("fields.gender.label")
    expect(container.textContent).not.toContain("fields.email.label")
    expect(container.textContent).not.toContain("fields.phoneNumber.label")
    expect(container.textContent).not.toContain("fields.firstName.label")
    expect(container.textContent).not.toContain("fields.lastName.label")
    expect(container.textContent).not.toContain("fields.language.label")
    expect(container.textContent).not.toContain("fields.timezone.label")
    expect(
      container.querySelector('[data-testid="add-custom-field"]'),
    ).toBeNull()
    expect(
      container.querySelector('[data-testid="reset-custom-fields"]'),
    ).toBeNull()
  })

  test("collapses and re-expands the details section on trigger click", () => {
    act(() => {
      root.render(
        <ContactDetail activeConversationId="conv-1" contact={baseContact} />,
      )
    })

    expect(container.textContent).toContain("fields.email.label")
    expect(
      container.querySelector('[data-testid="add-custom-field"]'),
    ).not.toBeNull()

    const trigger = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("messages.contactDetailsSection"),
    )
    expect(trigger).toBeDefined()

    act(() => {
      trigger?.click()
    })
    expect(trigger?.getAttribute("aria-expanded")).toBe("false")

    act(() => {
      trigger?.click()
    })
    expect(trigger?.getAttribute("aria-expanded")).toBe("true")
    expect(container.textContent).toContain("fields.email.label")
  })
})
