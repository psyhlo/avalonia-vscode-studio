// Culture names offered by the Add Language wizard. Pure module (no `vscode` import).

export const COMMON_CULTURES: readonly { readonly name: string; readonly label: string }[] = [
  { name: 'ar', label: 'Arabic' },
  { name: 'bg-BG', label: 'Bulgarian (Bulgaria)' },
  { name: 'ca', label: 'Catalan' },
  { name: 'cs-CZ', label: 'Czech (Czechia)' },
  { name: 'da-DK', label: 'Danish (Denmark)' },
  { name: 'de', label: 'German' },
  { name: 'de-DE', label: 'German (Germany)' },
  { name: 'el-GR', label: 'Greek (Greece)' },
  { name: 'en', label: 'English' },
  { name: 'en-GB', label: 'English (United Kingdom)' },
  { name: 'en-US', label: 'English (United States)' },
  { name: 'es', label: 'Spanish' },
  { name: 'es-ES', label: 'Spanish (Spain)' },
  { name: 'es-MX', label: 'Spanish (Mexico)' },
  { name: 'et-EE', label: 'Estonian (Estonia)' },
  { name: 'fa', label: 'Persian' },
  { name: 'fi-FI', label: 'Finnish (Finland)' },
  { name: 'fr', label: 'French' },
  { name: 'fr-FR', label: 'French (France)' },
  { name: 'fr-CA', label: 'French (Canada)' },
  { name: 'he-IL', label: 'Hebrew (Israel)' },
  { name: 'hi-IN', label: 'Hindi (India)' },
  { name: 'hr-HR', label: 'Croatian (Croatia)' },
  { name: 'hu-HU', label: 'Hungarian (Hungary)' },
  { name: 'id-ID', label: 'Indonesian (Indonesia)' },
  { name: 'it', label: 'Italian' },
  { name: 'it-IT', label: 'Italian (Italy)' },
  { name: 'ja-JP', label: 'Japanese (Japan)' },
  { name: 'ko-KR', label: 'Korean (Korea)' },
  { name: 'lt-LT', label: 'Lithuanian (Lithuania)' },
  { name: 'lv-LV', label: 'Latvian (Latvia)' },
  { name: 'nb-NO', label: 'Norwegian Bokmål (Norway)' },
  { name: 'nl', label: 'Dutch' },
  { name: 'nl-NL', label: 'Dutch (Netherlands)' },
  { name: 'pl-PL', label: 'Polish (Poland)' },
  { name: 'pt-BR', label: 'Portuguese (Brazil)' },
  { name: 'pt-PT', label: 'Portuguese (Portugal)' },
  { name: 'ro-RO', label: 'Romanian (Romania)' },
  { name: 'ru-RU', label: 'Russian (Russia)' },
  { name: 'sk-SK', label: 'Slovak (Slovakia)' },
  { name: 'sl-SI', label: 'Slovenian (Slovenia)' },
  { name: 'sr-Latn-RS', label: 'Serbian, Latin (Serbia)' },
  { name: 'sv-SE', label: 'Swedish (Sweden)' },
  { name: 'th-TH', label: 'Thai (Thailand)' },
  { name: 'tr-TR', label: 'Turkish (Türkiye)' },
  { name: 'uk-UA', label: 'Ukrainian (Ukraine)' },
  { name: 'vi-VN', label: 'Vietnamese (Vietnam)' },
  { name: 'zh-Hans', label: 'Chinese (Simplified)' },
  { name: 'zh-Hant', label: 'Chinese (Traditional)' },
];

/** BCP 47-ish culture name as accepted by .NET (`bg`, `bg-BG`, `sr-Latn-RS`, `zh-Hans`). */
export function isValidCultureName(name: string): boolean {
  return /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|\d{3}))?$|^[a-z]{2,3}-[A-Z][a-z]{3}$/.test(name);
}

/** Extracts the culture from a resource file name: `Strings.bg-BG.resx` → `bg-BG`, `Strings.resx` → `''`. */
export function cultureFromFileName(fileName: string, baseName: string, extension: string): string | undefined {
  if (!fileName.startsWith(`${baseName}.`) || !fileName.endsWith(`.${extension}`)) {
    return undefined;
  }
  const middle = fileName.slice(baseName.length + 1, fileName.length - extension.length - 1);
  if (middle === '') {
    return '';
  }
  return isValidCultureName(middle) ? middle : undefined;
}
