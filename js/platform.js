// Phones get the dashboard without the calendar, tasks, and notes widgets.
// ?mobile=1 or ?mobile=0 on the newtab URL overrides detection, so the phone
// layout can be previewed in desktop Chrome.

export const MOBILE_HIDDEN_WIDGETS = ["calendar", "tasks", "notes"];

export function isMobile() {
  const override = new URLSearchParams(globalThis.location?.search || "").get("mobile");
  if (override === "1") return true;
  if (override === "0") return false;
  if (navigator.userAgentData) return navigator.userAgentData.mobile;
  return /Mobi|iPhone|iPod/.test(navigator.userAgent);
}

export function isWidgetAvailable(id) {
  return !(isMobile() && MOBILE_HIDDEN_WIDGETS.includes(id));
}
