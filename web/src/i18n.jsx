import { createContext, useContext, useState } from 'react'
import en from './i18n/en.js'
import fr from './i18n/fr.js'

const DICT = { en, fr }

const I18nContext = createContext({ lang: 'en', setLang: () => {}, t: (k) => k })

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(localStorage.getItem('signhire_lang') || 'en')
  const setLang = (l) => {
    localStorage.setItem('signhire_lang', l)
    setLangState(l)
  }
  const t = (key) => DICT[lang]?.[key] ?? DICT.en[key] ?? key
  return <I18nContext.Provider value={{ lang, setLang, t }}>{children}</I18nContext.Provider>
}

export const useI18n = () => useContext(I18nContext)
