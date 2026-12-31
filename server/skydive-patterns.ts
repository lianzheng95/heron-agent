import { activities, leader, type Activity, type Evidence } from "./skydive-flash.js";

type Finding = { activity: Activity; name: string; days: string[]; observations: number };
export function visualPatterns(rows: Evidence[], validDays: string[]) {
  const valid = new Set(validDays);
  const daily = new Map<string, Map<Activity, number>>();
  const hours = new Map<string, Evidence[]>();
  for (const row of rows) {
    if (!valid.has(row.day)) continue;
    const id = row.day + "/" + row.hour;
    const group = hours.get(id) ?? [];
    group.push(row);
    hours.set(id, group);
    const counts = daily.get(row.day) ?? new Map<Activity, number>();
    counts.set(row.activity, (counts.get(row.activity) ?? 0) + row.count);
    daily.set(row.day, counts);
  }
  const leading = new Set<string>();
  for (const hour of hours.values()) {
    const main = leader(hour, true);
    if (main !== "unknown") leading.add(hour[0].day + "/" + main);
  }
  const suggestions: { id: string; text: string; evidence: string; days: string[] }[] = [];
  const temporary: Finding[] = [],
    pending: Finding[] = [];
  for (const activity of Object.keys(activities) as Activity[]) {
    if (activity === "unknown") continue;
    const name = activities[activity];
    const count = (day: string) => daily.get(day)?.get(activity) ?? 0;
    const days = [...valid].filter((d) => count(d) >= 3).sort();
    if (!days.length) continue;
    const strong = days.filter((d) => leading.has(d + "/" + activity));
    const observations = days.reduce((sum, d) => sum + count(d), 0);
    const detail = { activity, name, days, observations };
    const mainCount = strong.reduce((sum, d) => sum + count(d), 0);
    if (strong.length >= 3 && strong.length / valid.size >= 0.6) {
      suggestions.push({
        id: "visual-" + activity,
        text: "我经常在电脑上" + name + "。",
        days: strong,
        evidence:
          strong.length +
          "/" +
          valid.size +
          " 个有效日各至少观测 3 次，且有明确的主要活动时段。次数不代表时长。",
      });
    } else if (
      valid.size >= 4 &&
      strong.length >= 1 &&
      strong.length <= 2 &&
      mainCount >= 6 &&
      mainCount >= observations * 0.6 &&
      Date.parse(strong.at(-1)!) - Date.parse(strong[0]) <= 86400000
    ) {
      // Scattered single-frame interruptions must not turn a two-day burst
      // into a three-day habit or suppress it as a temporary assignment.
      temporary.push({ ...detail, days: strong, observations: mainCount });
    } else pending.push(detail);
  }
  return { suggestions, temporary, pending };
}
