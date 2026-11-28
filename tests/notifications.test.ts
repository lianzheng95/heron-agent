import test from "node:test";
import assert from "node:assert/strict";
import { NO_OUTBOUND_NOTIFICATION_NOTICE, needsNotificationNotice } from "../server/notifications.js";

test("notification notice is appended when the user asks to be notified", () => {
  assert.equal(needsNotificationNotice("有重要消息就通知我", "已创建监控。"), true);
  assert.equal(needsNotificationNotice("提醒我一下", "好的。"), true);
  assert.equal(needsNotificationNotice("notify me when it breaks", "Done."), true);
});

test("notification notice is not duplicated or added without a notification request", () => {
  assert.equal(
    needsNotificationNotice("通知我", `已创建监控。${NO_OUTBOUND_NOTIFICATION_NOTICE}`),
    false,
  );
  assert.equal(needsNotificationNotice("监控 arXiv", "已创建监控。"), false);
});
