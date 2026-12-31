// Every notification type a person can receive needs wording in every language.
//
// The toast (src/contexts/notification-context.tsx) and the notification list
// (src/components/notification-popup.tsx) both look the wording up with
// `notifications.types.${action}`. A type with no entry shows the raw key on
// screen ("notifications.types.approval_requested"). locale-parity.test.ts
// cannot catch that: a key missing from en.json is missing everywhere, so the
// languages still agree.

import { describe, expect, it } from "vitest";
import { locales } from "../config";
import {
  ACTIVITY_NOTIFICATION_TYPES,
  AGENT_ONLY_NOTIFICATION_TYPES,
} from "../../services/notification-types";

import en from "../../../messages/en.json";
import zh from "../../../messages/zh.json";
import ko from "../../../messages/ko.json";
import ja from "../../../messages/ja.json";

type TypeWording = Record<string, unknown>;
const WORDING: Record<string, TypeWording> = {
  en: en.notifications.types,
  zh: zh.notifications.types,
  ko: ko.notifications.types,
  ja: ja.notifications.types,
};

// Types created outside the activity listener that go to a person. There is no
// shared table for these, so a new one has to be added here by hand.
const DIRECT_PERSON_TYPES = [
  "mentioned", // mention.service.ts
  "agent_checkin", // notification.service.ts emitAgentCheckin (sent to the owner; the toast hides it)
  "at_job_missed", // notification-listener.ts, to the job's creator
  "pending_digest", // pending-digest.service.ts
  "task_set_can_start", // task-set-notice.service.ts, to a person who owns the idea
  "task_set_pr_closed",
  "pull_request_ready", // pull-request-review-notice.service.ts, to the idea's person
  "pull_request_too_large",
  "pull_request_needs_work", // pull-request-watch.service.ts, to the idea's person when no agent is assigned
  "external_inbound_unhealthy", // external-comms/health.ts
  "external_inbound_recovered",
  "external_inbound_rebuild_failed",
];

const activityTypes = [...new Set(Object.values(ACTIVITY_NOTIFICATION_TYPES))];
const personTypes = [
  ...activityTypes.filter((type) => !AGENT_ONLY_NOTIFICATION_TYPES.has(type)),
  ...DIRECT_PERSON_TYPES,
];

describe("notification type wording", () => {
  it("covers every registered language", () => {
    expect(Object.keys(WORDING).sort()).toEqual([...locales].sort());
  });

  it.each([...locales])("%s.json has wording for every type a person can receive", (locale) => {
    const missing = personTypes.filter((type) => {
      const wording = WORDING[locale][type];
      return typeof wording !== "string" || wording.trim().length === 0;
    });
    expect(missing, `${locale}.json has no notifications.types entry for:\n${missing.join("\n")}`).toEqual([]);
  });

  it("only exempts types the listener really writes", () => {
    // A stale name here would exempt nothing; a renamed type would lose its exemption silently.
    const unknown = [...AGENT_ONLY_NOTIFICATION_TYPES].filter((type) => !activityTypes.includes(type));
    expect(unknown).toEqual([]);
  });
});
