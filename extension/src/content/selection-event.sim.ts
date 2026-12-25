import assert from "node:assert/strict";
import test from "node:test";
import { parseSelectionEvent } from "./selection-event.js";

const NOW = new Date(2026, 11, 24, 21, 0);

const at = (text: string) => parseSelectionEvent(text, NOW)?.start.getTime();

const time = (month: number, day: number, hour = 0, minute = 0, year = 2026) => new Date(year, month - 1, day, hour, minute).getTime();

test("选中的时段换算成正确的钟点", () => {
  assert.equal(at("12月30日 中午11点半"), time(12, 30, 11, 30));
  assert.equal(at("12月30日 中午12点"), time(12, 30, 12));
  assert.equal(at("12月30日 中午1点"), time(12, 30, 13));
  assert.equal(at("12月30日 下午3点"), time(12, 30, 15));
  assert.equal(at("12月30日晚8点"), time(12, 30, 20));
  assert.equal(at("12月30日 凌晨2点"), time(12, 30, 2));
  assert.equal(at("Dec 30, 9pm"), time(12, 30, 21));
  assert.equal(at("Dec 30 12:30 PM"), time(12, 30, 12, 30));
  assert.equal(at("Dec 30 12:00 am"), time(12, 30));
});

test("晚上12点是当天结束，落在第二天零点", () => {
  assert.equal(at("12月30日 晚上12点"), time(12, 31));
  assert.equal(at("12月31日 晚上12点"), time(1, 1, 0, 0, 2027));
});

test("不到一天前的晚间时间仍算今年", () => {
  assert.equal(at("12月23日 晚上11点"), time(12, 23, 23));
});

test("只有真正的月份名才算日期", () => {
  assert.equal(at("December 30"), time(12, 30));
  assert.equal(at("Sept. 5, 2026"), time(9, 5));

  for (const text of ["Market 5", "Mary 12 people", "Decent 5 stars", "Marvel 3", "Junior 4", "v2024.12.5", "2月30日", "12月30日 25点"]) assert.equal(parseSelectionEvent(text, NOW), null, text);
});

test("日在前的英文日期照样认对；只有月份和年份不算日期", () => {
  assert.equal(at("30 December 2026"), time(12, 30));
  assert.equal(at("25 Dec 2026, 9pm"), time(12, 25, 21));
  assert.equal(at("12th of January 2027"), time(1, 12, 0, 0, 2027));
  assert.equal(at("5 May 2027"), time(5, 5, 0, 0, 2027));
  assert.equal(at("25 DEC 2026"), time(12, 25));
  for (const text of ["09:15 December 30, 2026", "09: 15 December 30, 2026", "Room B2 December 30, 2026"]) assert.equal(at(text), time(12, 30), text);
  for (const text of ["December 2026", "5 may be late"]) assert.equal(parseSelectionEvent(text, NOW), null, text);
});
