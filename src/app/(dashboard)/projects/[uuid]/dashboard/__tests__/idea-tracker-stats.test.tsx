// @vitest-environment jsdom
//
// "Recent activity" on the Overview page takes its texts from the same place as the Activity page (activity-text.ts).

import React from "react";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "../../../../../../../messages/en.json";
import ja from "../../../../../../../messages/ja.json";
import ko from "../../../../../../../messages/ko.json";
import zh from "../../../../../../../messages/zh.json";

vi.mock("@/contexts/realtime-context", () => ({ useRealtimeEntityTypeEvent: () => undefined }));

import { ACTIVITY_ACTIONS, activityAction } from "@/lib/activity-text";
import { IdeaTrackerStats } from "../idea-tracker-stats";

afterEach(cleanup);

const stats = {
  ideas: { total: 0, open: 0 },
  tasks: { total: 0, inProgress: 0, todo: 0, toVerify: 0, done: 0 },
  proposals: { total: 0, pending: 0 },
  documents: { total: 0 },
};

/** The sentence of each row. A missing message is an error here, not a key on the screen. */
function sentences(locale: string, messages: typeof en, rows: { action: string; targetType?: string; actorType?: string }[]) {
  const errors: unknown[] = [];
  const recentActivities = rows.map(({ action, targetType = "task", actorType = "user" }, index) => ({
    uuid: `activity-${index}`, action, targetType, actorType, actorName: actorType === "system" ? "System" : "Dana Reyes", createdAt: new Date().toISOString(),
  }));
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC" onError={(error) => errors.push(error)}>
      <IdeaTrackerStats projectUuid="project" initialData={{ stats, recentActivities }} />
    </NextIntlClientProvider>,
  );
  expect(errors).toEqual([]);
  return [...container.querySelectorAll("p")].map((line) => line.textContent);
}

describe.each(Object.entries({ en, zh, ja, ko }))("%s Overview page: recent activity", (locale, raw) => {
  const messages = raw as typeof en;
  const text = messages.activity;

  it("names a normal action and each change of the blocked flag, with the kind of item", () => {
    expect(sentences(locale, messages, [
      { action: "created", targetType: "idea" },
      { action: "blocked" },
      { action: "block_changed" },
      { action: "unblocked" },
    ])).toEqual([
      `Dana Reyes ${text.actionCreated} ${text.entityIdea}`,
      `Dana Reyes ${text.actionBlocked} ${text.entityTask}`,
      `Dana Reyes ${text.actionBlockChanged} ${text.entityTask}`,
      `Dana Reyes ${text.actionUnblocked} ${text.entityTask}`,
    ]);
  });

  it("has a text for every action the Activity page has a text for", () => {
    const actions = Object.keys(ACTIVITY_ACTIONS);
    const texts = messages as unknown as Record<string, Record<string, string>>;
    expect(sentences(locale, messages, actions.map((action) => ({ action })))).toEqual(actions.map((action) => {
      const [namespace, key] = activityAction(action).i18nKey.split(".");
      return `Dana Reyes ${texts[namespace][key]} ${text.entityTask}`;
    }));
  });

  it("localizes the system actor and names a stored status change", () => {
    expect(sentences(locale, messages, [{ action: "status_changed", actorType: "system" }])).toEqual([
      `${messages.common.system} ${text.actionStatusChanged} ${text.entityTask}`,
    ]);
  });

  it("identifies project group audit events", () => {
    expect(sentences(locale, messages, [
      { action: "group_updated", targetType: "project_group" },
      { action: "group_deleted", targetType: "project_group" },
    ])).toEqual([
      `Dana Reyes ${text.actionGroupUpdated} ${text.entityProjectGroup}`,
      `Dana Reyes ${text.actionDeleted} ${text.entityProjectGroup}`,
    ]);
  });

  it("shows an unknown action or kind of item with a neutral text, never the raw code", () => {
    expect(sentences(locale, messages, [
      { action: "constructor" },
      { action: "something_new", targetType: "new_kind" },
    ])).toEqual([
      `Dana Reyes ${text.actionUpdated} ${text.entityTask}`,
      `Dana Reyes ${text.actionUpdated} ${text.entityProject}`,
    ]);
  });
});

it("uses every action text of the message file", () => {
  const wired = [...new Set(Object.values(ACTIVITY_ACTIONS).map(({ i18nKey }) => i18nKey.replace("activity.", "")))];
  const written = Object.keys(en.activity).filter((key) => key.startsWith("action"));
  expect(wired.sort()).toEqual(written.sort());
});
