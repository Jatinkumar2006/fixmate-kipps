# Kipps.AI API Recon Notes

Source schema: [kipps-openapi.yaml](file:///d:/fixmate%20project/docs/kipps-openapi.yaml)
Downloaded from: `https://backend.kipps.ai/api/schema/` (HTTP 200, 7,100 lines, 90 operations, 95 schemas)
API title/version: `Kipps AI API` — `1.0.0 (v1)`

> All endpoints, methods, and bodies below come strictly from `docs/kipps-openapi.yaml`. No endpoints are invented.

---

## 1. Auth Header Format

| Item | OpenAPI finding | Live recon result (`scripts/recon.js`, 21 Dec 2026) |
|---|---|---|
| Security scheme | `components.securitySchemes.ApiKey`: `type: apiKey`, `in: header`, `name: Authorization` | **Confirmed:** `Authorization: Api-Key <key>` returns **`HTTP 200`**. `Bearer`, `Token`, raw `<key>`, and `X-API-Key` all return `HTTP 401`. |
| Env var | Configure via `KIPPS_AUTH_PREFIX` | Set **`KIPPS_AUTH_PREFIX=Api-Key`** in `.env`. |
| Tenant header | `GET /tenant/user-profile/` requires `X-Organization-ID: <org-uuid>`. | Not required on Contacts/Voicebot/Campaigns endpoints. |
| Alternative login | `POST /api/login/` takes `{ username, password }` → returns JWT `{ access, refresh }`. | — |

---

## 2. Contacts CRUD (Create / Find / Update)

### List / Search / Find
- **Endpoint:** `GET /api/v1/contacts/contacts/`
- **Query params:** `page` (int), `page_size` (int, up to 1000), `search` (string — matches name, phone number, email, or tag name)
- **Response (`200`):** `PaginatedContactList` (`{ count, next, previous, results: Contact[] }`)
- **Retrieve by UUID:** `GET /api/v1/contacts/contacts/{id}/` → `Contact` (`id` is UUID)
- **Lookup by phone:** `GET /api/v1/contacts/view-details/{phone_number}/` → `ContactMetaResponse` (`{ id: integer|null, email, tags: string[], custom_fields, source }`) — *note ID type mismatch (integer here vs UUID elsewhere).*
- **Advanced filter:** `POST /api/v1/contacts/contacts/filter/?page=1&page_size=50` (and alias `POST /api/v1/contacts/filter/`)
  - Body (`ContactFilterRequestRequest`):
    ```json
    {
      "filters": [{ "field": "phone_number", "operator": "equals", "value": "+919876543210" }],
      "filter_logic": "AND",
      "tags": ["approved-resident"],
      "tag_logic": "OR",
      "exclude_values": []
    }
    ```
  - Custom fields filter syntax: `field: "custom_<custom_field_uuid>"`.

### Create
- **Endpoint:** `POST /api/v1/contacts/contacts/`
- **Body (`ContactCreateUpdateRequest`, required: `phone_number`):**
  ```json
  {
    "first_name": "string|null",
    "last_name": "string|null",
    "phone_number": "+919876543210",
    "email": "string|null",
    "tags": ["approved-resident"],
    "custom_fields": { "<key>": "<value>" },
    "source": "MANUAL",
    "assignee": "<user-uuid>|null"
  }
  ```
- **Allowed `source` enum values:** `CSV`, `META_ADS`, `GOOGLE_ADS`, `ZOHO_CRM`, `LINKEDIN_ADS`, `GOOGLE_SHEET`, `WEB_CALL`, `PHONE_CALL`, `WHATSAPP`, `WORKFLOW_WEBHOOK`, `VOICE_CALL`, `MANUAL`, `MCP`.
- **Response (`201`):** OpenAPI schema (`ContactCreateUpdate`) omits `id`, **but live recon confirmed `POST /api/v1/contacts/contacts/` DOES return `id` (UUID)** along with `first_name`, `last_name`, `phone_number`, `email`, `tags`, `custom_fields`, `source`, `assignee`, `assignee_name`, `created_at`, `updated_at`.

### Update
- **Full update:** `PUT /api/v1/contacts/contacts/{id}/` (`id` = UUID, body `ContactCreateUpdateRequest`) → `200`
- **Partial update:** `PATCH /api/v1/contacts/contacts/{id}/` (`id` = UUID, body `PatchedContactCreateUpdateRequest` — all fields optional) → `200`
  - **Live recon confirmed behavior:**
    - `tags`: **REPLACES** the existing tag array (so `src/services/kipps.js` always GETs & merges existing tags before PATCHing, removing old `stage:*` tags).
    - `custom_fields`: **MERGES** keys (existing keys not in the PATCH body are preserved) and accepts field **names** (not UUIDs).
- **From call:** `POST /api/v1/contacts/contacts/from-call/` body `{ phone_call_id, caller_number }` → `{ message, contact_id: integer }`.
- **Bulk import:** `POST /api/v1/contacts/contacts/bulk_upload/` (multipart `csv_file`, `column_mapping`) and `POST /api/v1/contacts/contacts/bulk_upload_text/` (`{ csv_text }`, first row header: `phone_number`, `first_name`, `last_name`, `email`, `tags`, extra cols become custom fields).
- **Delete:** **NOT FOUND** in OpenAPI (even though endpoint descriptions warn about deletion, no `DELETE` operation is exposed in the schema).

### Fallback / Gap Notes
- Even though live `POST` returns `id`, `src/services/kipps.js` retains the `?search=<phone>` fallback in case a response ever omits it.
- Live recon confirmed `custom_fields` already includes `category`, `last_ticket_id`, `priority`, `rating`, `room`, `stage`, `zone`, and `tags` already contains category/priority/alert tags. `voicebots`, `campaigns`, and `whatsapp-agents` returned `0` prior to dashboard setup.

---

## 3. Tags, Custom Fields, and Stage

### Tags
- **List:** `GET /api/v1/contacts/tags/` → `Tag[]` (`{ id: uuid, name, created_at, updated_at }`)
- **Create:** `POST /api/v1/contacts/tags/` body `{ name }` → `201 Tag`
- **Retrieve/Update/Patch:** `GET|PUT|PATCH /api/v1/contacts/tags/{id}/`
- **On contact:** `ContactCreateUpdateRequest.tags` is `string[]` (tag names). Response `Contact.tags` is `Tag[]` (objects).

### Custom Fields
- **List:** `GET /api/v1/contacts/custom-fields/` → `CustomField[]` (`{ id: uuid, name, type, options, created_at, updated_at }`)
- **List field names:** `GET /api/v1/contacts/fields-names/` → `string[]`
- **Create:** `POST /api/v1/contacts/custom-fields/` body:
  ```json
  {
    "name": "stage",
    "type": "single_select",
    "options": ["Registered", "New complaint", "Assigned", "In progress", "Resolved", "Closed", "Reopened", "Escalated"]
  }
  ```
- **Allowed `type` values:** `text`, `number`, `date`, `boolean`, `single_select`, `multi_select`.
- **Retrieve/Update/Patch:** `GET|PUT|PATCH /api/v1/contacts/custom-fields/{id}/`

### Stage / Pipeline
- **Dedicated Contact `stage` or `pipeline` field:** **NOT FOUND** (0 occurrences of `stage` in the entire OpenAPI spec; `pipeline` only refers to `RAGPipeline`).
- **Fallback (clean & native):**
  1. Create a `single_select` custom field named `stage` (options: `Registered`, `New complaint`, `Assigned`, `In progress`, `Resolved`, `Closed`, `Reopened`, `Escalated`).
  2. Mirror current stage as a tag too if helpful for filtering in Kipps campaigns (e.g., `stage:escalated`), and store `role`, `property`, `block`, `room`, `zone`, `identifier`, `last_ticket_id`, `category`, `priority`, `last_rating` as custom fields.

---

## 4. Can the Voice / WhatsApp Agent Call Our External API?

| Capability | OpenAPI finding |
|---|---|
| Voicebot read functions | `GET /speech/voicebot-functions/{id}/` → `{ id, name, functions: string }` (**read-only** in schema) |
| Voicebot create/edit custom functions via API | **NOT FOUND** in OpenAPI — no `POST`/`PUT`/`PATCH` endpoint for functions. |
| Voicebot post-call/event webhook | `Voicebot.webhook_url` (`PATCH /speech/voicebot/{id}/` accepts `webhook_url`, max 255 chars). |
| Voicebot `function_calls_count` | Field exists on `Voicebot`, confirming voicebots support tool/function calls. |
| Chatbot/WhatsApp custom tools via API | **NOT FOUND** — only `enable_shopify_mcp_tools` and `lead_webhook_url` appear on `Chatbot`. |
| **Fallback / how we use it** | Configure custom HTTP function calls (`get_context`, `create_ticket`, `get_ticket_status`, `update_ticket`, `confirm_ticket`, `escalate_ticket`) manually in the **Kipps Voicebot dashboard** (documented in `docs/agent-setup.md` in Phase 5). If the Kipps UI does not allow arbitrary external HTTP tools for your plan/agent, fall back to: (a) setting `Voicebot.webhook_url` to our backend's post-call webhook and extracting complaint JSON on call end, OR (b) bridging via **n8n/Zapier** or Kipps Campaign Workflow webhook nodes. Verify in the Kipps dashboard before Phase 5. |

---

## 5. Trigger an Outbound Voice Call

- **Direct `POST /calls` / `make-call` endpoint:** **NOT FOUND** in OpenAPI.
- **Documented API mechanism (Campaign Workflow Webhook):**
  - `POST /campaign/webhook/{campaign_uuid}/inbound/`
  - `POST /campaign/webhook/{campaign_uuid}/{node_id}/inbound/`
  - Schema description: *"Inbound endpoint for the workflow builder's API/Webhook trigger node — an external system (CRM, website form, ad platform) POSTs a lead here, and it starts one Temporal workflow execution for that lead, entering the campaign's workflow graph. The body is one contact object, or up to MAX_CONTACTS_PER_REQUEST contacts as a JSON array (or `{"contacts": [...]}`); each contact starts its own workflow execution."*
  - Campaign supports `voicebot_id`, `phone_integration_id`, `audience_source: "WORKFLOW_WEBHOOK"`, and `workflow_data`.
- **Campaign management endpoints available:**
  - `GET /campaign/campaigns/` / `POST /campaign/campaigns/`
  - `GET /campaign/campaigns/{uuid}/inbound-calls/` → `PhoneCall[]`
  - `POST /campaign/campaigns/{uuid}/start/`, `/stop/`, `/resume/`
  - `GET /campaign/leads/?campaign=<uuid>`, `POST /campaign/leads/`
  - `GET /campaign/leads/{uuid}/workflow-status/`
  - `POST /campaign/leads/terminate-workflow/`
- **Fallback if campaign workflow webhook is not configured or calling credits/number aren't active:**
  - Add lead via `POST /campaign/leads/` (`{ phone_number, name, extra_info, campaign }`) + trigger campaign via dashboard / `start`.
  - For local/demo mode when outbound PSTN isn't provisioned yet, `channels/voice.js` logs the outbound call payload cleanly into `call_logs` with `outcome: 'queued_mock'` or `'api_error'`, and retries/alerts on dashboard.

---

## 6. Send WhatsApp

- **Direct free-form WhatsApp message endpoint:** **NOT FOUND** in OpenAPI.
- **Available template-send endpoints:**
  1. `POST /integrations/external/whatsapp/send-template/`
     ```json
     {
       "agent_uuid": "<uuid|null>",
       "to": "+919876543210",
       "template_name": "<approved_template_name>",
       "parameters": {},
       "conversation_id": "<uuid|null>",
       "template_components": null
     }
     ```
  2. `POST /integrations/whatsapp-agent/send-template/` — same body + optional `whatsapp_number: string`.
- **Discovery/read endpoints:**
  - `GET /integrations/external/whatsapp/agents/`
  - `GET /integrations/external/whatsapp/templates/?agent_uuid=<uuid>`
  - `GET /integrations/external/whatsapp/template-fields/?agent_uuid=<uuid>&template_id=<id>`
  - `GET /integrations/get-whatsapp-templates/?chatbot_id=<>&whatsapp_agent_id=<>&whatsapp_number_id=<>`
  - `GET /integrations/whatsapp-conversation-by-number/?agent=all&search=<phone>`
  - `GET /integrations/whatsapp-user/`
  - `GET /campaign/whatsapp-status/{campaign_uuid}/`
- **Fallback (active situation):** Since Meta WhatsApp Business display-name approval is pending (error 131037), `channels/whatsapp.js` implements the exact `send-template` contract behind `ACTIVE_CHANNEL=voice|whatsapp`, and **voice is the primary demo channel**.

---

## 7. Hand Off to Human

- **Dedicated REST endpoint to trigger live transfer/handoff:** **NOT FOUND** in OpenAPI.
- **What IS in OpenAPI:**
  - `VoicebotTemplate.voicebot` description notes: *"Any agent this voicebot hands calls off to (its Agent Handoff functions) is created alongside it automatically — see AgentHandoffFunction."*
  - `PhoneCall` records `transferred_to_human: boolean` and `human_assignment: integer|null` (staff member assigned).
- **Fallback:**
  1. Configure an **Agent Handoff / Call Transfer** rule in the Kipps Voicebot dashboard targeting the Chief Warden's phone number (for angry callers, safety, or 2 failed understandings).
  2. On backend escalation (`escalate_ticket` or cron escalation), mark Contact `stage = Escalated`, tag `escalated`, trigger outbound call to Chief Warden via the campaign webhook, and surface the full `ticket_events` timeline in `/admin`.

---

## 8. Webhooks

| Direction | Endpoint / Field | Notes |
|---|---|---|
| **External → Kipps (inbound trigger)** | `POST /campaign/webhook/{campaign_uuid}/inbound/` | Starts Temporal workflow execution for one contact or `{ "contacts": [...] }`. |
| **External → Kipps (specific node)** | `POST /campaign/webhook/{campaign_uuid}/{node_id}/inbound/` | Same, targeting a specific workflow trigger node. |
| **Kipps → External (voicebot webhook)** | `Voicebot.webhook_url` (`PATCH /speech/voicebot/{id}/`) | Max 255 chars; receives call/event callbacks (exact payload format **not documented** in OpenAPI — capture & log sanitized payload shape in Phase 5). |
| **Kipps → External (chatbot lead webhook)** | `Chatbot.lead_webhook_url` | Max 255 chars; lead submission callback. |
| **Campaign webhook secret** | `Campaign.webhook_secret` (read-only) | Returned on `GET /campaign/campaigns/{uuid}/`. |
| **Inbound call history** | `GET /campaign/campaigns/{uuid}/inbound-calls/` | Returns `PhoneCall[]` with `call_transcript`, `sentiment`, `user_intent`, `tool_used`, `call_end_status`, `transferred_to_human`. |

---

## 9. Notable Spec Observations (for potential Kipps bug/feedback bonus)

1. **Auth scheme ambiguity:** `securitySchemes.ApiKey` sets `in: header, name: Authorization` without stating the prefix (`Api-Key` vs `Bearer` vs `Token` vs raw).
2. **Contact ID type inconsistency:** `GET /api/v1/contacts/contacts/{id}/` requires a `uuid`, whereas `GET /api/v1/contacts/view-details/{phone_number}/` and `POST /api/v1/contacts/contacts/from-call/` declare `id`/`contact_id` as `integer`.
3. **Create response missing `id`:** `POST /api/v1/contacts/contacts/` documents response schema `ContactCreateUpdate`, which omits the generated `id` (UUID).
4. **Delete warning without delete endpoint:** Contact endpoint descriptions warn about permanent contact deletion, but no `DELETE` operation is defined in the schema.
5. **Voicebot functions read-only:** `GET /speech/voicebot-functions/{id}/` exists, with no corresponding schema for the `functions` JSON string or write endpoints.
6. **Note on reporting:** Only report real platform/security flaws discovered through live testing with clear repro steps to `tech@kipps.ai` — never probe unauthorized endpoints.
