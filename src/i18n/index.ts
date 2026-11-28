import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from './en';
import zh from './zh';
import { enGames, zhGames } from './games';

const resources = { en: { translation: { ...en, ...enGames } }, zh: { translation: { ...zh, ...zhGames } } };

function updateDocument(language: string) {
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
  document.title = i18n.t('hub.name', { lng: language });
}

i18n.on('languageChanged', updateDocument);
void i18n.use(initReactI18next).init({
  resources,
  lng: navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});
