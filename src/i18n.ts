import { useEffect, useState } from "react";
import en from "./i18n/en.json";
import ru from "./i18n/ru.json";
import uk from "./i18n/uk.json";

const messages = { en, ru, uk };
function language(raw: string): keyof typeof messages {
  const code = raw.toLowerCase().split(/[-_]/)[0];
  if (code === "russian" || code === "ru") return "ru";
  if (code === "ukrainian" || code === "uk") return "uk";
  return "en";
}

export type Preference = "system" | keyof typeof messages;
let preference: Preference = "system";
const listeners = new Set<(value: Preference) => void>();

export function applyLanguage(value: Preference) {
  if (value !== "system" && !Object.prototype.hasOwnProperty.call(messages, value)) return;
  if (value === preference) return;
  preference = value;
  listeners.forEach(update => update(value));
}

const fallback = language(navigator.language);
const steamLanguage = Promise.resolve().then(async () =>
  language(await window.SteamClient.Settings.GetCurrentLanguage())
).catch(() => fallback);

let systemLanguage = fallback;
void steamLanguage.then(code => { systemLanguage = code; });
export function menuStrings() {
  return messages[preference === "system" ? systemLanguage : preference];
}

export function useLanguage() {
  const [system, setLocale] = useState(fallback);
  const [selected, setSelected] = useState(preference);
  useEffect(() => {
    let mounted = true;
    listeners.add(setSelected);
    setSelected(preference);
    void steamLanguage.then(code => { if (mounted) setLocale(code); });
    return () => { mounted = false; listeners.delete(setSelected); };
  }, []);
  const locale = selected === "system" ? system : selected;
  return { preference: selected, locale, t: messages[locale] };
}

export function errorText(t: typeof en, code: string) {
  return code.startsWith("err") && Object.prototype.hasOwnProperty.call(t, code)
    ? t[code as keyof typeof en] : code;
}
