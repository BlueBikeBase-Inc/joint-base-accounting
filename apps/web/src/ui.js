export { yen as money } from "./labels.ts";
export const by = (id) => document.getElementById(id);
export const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
};
export const jst = (d) =>
  new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(d));
export function button(label, fn) {
  const b = node("button", label);
  b.type = "button";
  b.onclick = () =>
    Promise.resolve(fn()).catch((e) => (by("message").textContent = e.message));
  return b;
}
export function confirmAction(title, details) {
  const dialog = node("dialog"),
    heading = node("h2", title + "の確認");
  heading.id = "confirm-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.append(heading);
  for (const text of details) dialog.append(node("p", text));
  const back = node("button", "入力に戻る"),
    yes = node("button", "確定する");
  back.onclick = () => dialog.close();
  yes.onclick = () => dialog.close("yes");
  dialog.append(back, yes);
  document.body.append(dialog);
  return new Promise((resolve) => {
    dialog.onclose = () => {
      const answer = dialog.returnValue === "yes";
      dialog.remove();
      resolve(answer);
    };
    dialog.showModal();
    back.focus();
  });
}
export function save(blob, name) {
  const url = URL.createObjectURL(blob),
    a = node("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function table(root, head, rows) {
  const t = node("table"),
    h = node("tr");
  head.forEach((x) => h.append(node("th", x)));
  t.append(h);
  for (const row of rows) {
    const tr = node("tr");
    row.forEach((x) => tr.append(node("td", x)));
    t.append(tr);
  }
  root.append(t);
}
