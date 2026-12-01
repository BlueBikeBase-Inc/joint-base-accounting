import { present } from "../../line-bot/src/presenter.ts";
import { registry } from "../../line-bot/src/registry.ts";
import { node } from "./ui.js";
export function botPreview(card, api, scopes) {
  const wrapper = node("details"),
    select = node("select"),
    bubble = node("div");
  wrapper.className = "bot-preview";
  wrapper.append(node("summary", "BOT返信のプレビュー"));
  const label = node("label", "確認する返信");
  label.append(select);
  for (const [key, entry] of registry)
    if (key === "/help" || entry.query)
      select.add(new Option(entry.label, key));
  wrapper.append(label, bubble);
  card.append(wrapper);
  let revision = 0;
  async function render() {
    const ticket = ++revision,
      entry = registry.get(select.value);
    const data =
      entry.query && scopes.includes(entry.query)
        ? await api("summary/" + entry.query)
        : null;
    if (ticket !== revision) return;
    const message = present(
      entry.label,
      "",
      entry.query,
      data,
      !entry.query,
      () => "",
    );
    bubble.replaceChildren();
    for (const item of [
      ...message.contents.body.contents,
      ...message.contents.footer.contents,
    ].flatMap((part) => part.contents ?? [part]))
      bubble.append(
        node(
          item.type === "button" ? "span" : item.weight ? "h3" : "p",
          item.action?.label ?? item.text,
        ),
      );
  }
  const refresh = () =>
    render().catch((e) => bubble.replaceChildren(node("p", e.message)));
  select.onchange = refresh;
  wrapper.ontoggle = () => {
    if (wrapper.open) refresh();
  };
}
