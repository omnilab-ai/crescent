/* Locale registry: the partial catalogues (deep-merged over English at load,
   see ../index.tsx) plus the picker metadata — every language named in its own
   script, English as the secondary hint. */

import type { Locale, LocaleLabel, LocaleMessages } from "../index";
import ar from "./ar";
import de from "./de";
import es from "./es";
import fr from "./fr";
import hi from "./hi";
import id from "./id";
import ja from "./ja";
import ko from "./ko";
import pt from "./pt";
import ru from "./ru";
import th from "./th";
import vi from "./vi";
import zhHans from "./zh-Hans";
import zhHant from "./zh-Hant";

/** English lives in ../index.tsx (the source of truth), so it is absent here. */
export const CATALOGUES: Partial<Record<Locale, LocaleMessages>> = {
  "zh-Hant": zhHant,
  "zh-Hans": zhHans,
  ja,
  ko,
  fr,
  de,
  es,
  ru,
  hi,
  id,
  th,
  vi,
  pt,
  ar,
};

/** Picker order: English first, then the markets the console ships for. */
export const LOCALE_LABELS: LocaleLabel[] = [
  { tag: "en", native: "English", english: "English" },
  { tag: "zh-Hant", native: "繁體中文", english: "Chinese (Traditional)" },
  { tag: "zh-Hans", native: "简体中文", english: "Chinese (Simplified)" },
  { tag: "ja", native: "日本語", english: "Japanese" },
  { tag: "ko", native: "한국어", english: "Korean" },
  { tag: "fr", native: "Français", english: "French" },
  { tag: "de", native: "Deutsch", english: "German" },
  { tag: "es", native: "Español", english: "Spanish" },
  { tag: "ru", native: "Русский", english: "Russian" },
  { tag: "hi", native: "हिन्दी", english: "Hindi" },
  { tag: "id", native: "Bahasa Indonesia", english: "Indonesian" },
  { tag: "th", native: "ไทย", english: "Thai" },
  { tag: "vi", native: "Tiếng Việt", english: "Vietnamese" },
  { tag: "pt", native: "Português", english: "Portuguese" },
  { tag: "ar", native: "العربية", english: "Arabic" },
];
