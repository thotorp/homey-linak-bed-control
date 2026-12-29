'use strict';

// The text of the notifications about the firmware on the Bluetooth proxy.
//
// The app has no locales/ folder, so `homey.__` has nothing to look up in. The
// settings page carries its own language table for the same reason, and this is
// the same solution for the two sentences that end up outside the page.
//
// Two kinds:
//   installed  the board updated itself while nobody was looking
//   news       a newer version exists, but automatic updates are off
//
// Both arrive when the user does not have the app open, so they must stand on
// their own: no "tap here", no assumption about what is on the screen.

const TEXTS = {
  en: {
    installed: 'The bed\'s Bluetooth proxy updated itself to firmware {version}.',
    news: 'Firmware {version} is out for the bed\'s Bluetooth proxy. Open the app settings to install it.',
  },
  no: {
    installed: 'Bluetooth-proxyen til sengen oppdaterte seg selv til firmware {version}.',
    news: 'Firmware {version} er ute for Bluetooth-proxyen til sengen. Åpne appinnstillingene for å installere den.',
  },
  da: {
    installed: 'Sengens Bluetooth-proxy opdaterede sig selv til firmware {version}.',
    news: 'Firmware {version} er ude til sengens Bluetooth-proxy. Åbn appindstillingerne for at installere den.',
  },
  sv: {
    installed: 'Sängens Bluetooth-proxy uppdaterade sig själv till firmware {version}.',
    news: 'Firmware {version} finns till sängens Bluetooth-proxy. Öppna appinställningarna för att installera den.',
  },
  de: {
    installed: 'Der Bluetooth-Proxy des Bettes hat sich auf Firmware {version} aktualisiert.',
    news: 'Firmware {version} ist für den Bluetooth-Proxy des Bettes da. Öffne die App-Einstellungen, um sie zu installieren.',
  },
  nl: {
    installed: 'De Bluetooth-proxy van het bed heeft zichzelf bijgewerkt naar firmware {version}.',
    news: 'Firmware {version} is er voor de Bluetooth-proxy van het bed. Open de app-instellingen om hem te installeren.',
  },
  fr: {
    installed: 'Le proxy Bluetooth du lit s\'est mis à jour vers le micrologiciel {version}.',
    news: 'Le micrologiciel {version} est disponible pour le proxy Bluetooth du lit. Ouvrez les réglages de l\'application pour l\'installer.',
  },
  it: {
    installed: 'Il proxy Bluetooth del letto si è aggiornato al firmware {version}.',
    news: 'Il firmware {version} è disponibile per il proxy Bluetooth del letto. Apri le impostazioni dell\'app per installarlo.',
  },
  es: {
    installed: 'El proxy Bluetooth de la cama se actualizó al firmware {version}.',
    news: 'El firmware {version} ya está disponible para el proxy Bluetooth de la cama. Abre los ajustes de la aplicación para instalarlo.',
  },
  pl: {
    installed: 'Proxy Bluetooth łóżka zaktualizowało się do firmware {version}.',
    news: 'Firmware {version} jest dostępny dla proxy Bluetooth łóżka. Otwórz ustawienia aplikacji, aby go zainstalować.',
  },
  ru: {
    installed: 'Bluetooth-прокси кровати обновился до прошивки {version}.',
    news: 'Вышла прошивка {version} для Bluetooth-прокси кровати. Откройте настройки приложения, чтобы установить её.',
  },
  ko: {
    installed: '침대의 블루투스 프록시가 펌웨어 {version}(으)로 스스로 업데이트했습니다.',
    news: '침대의 블루투스 프록시용 펌웨어 {version}이(가) 나왔습니다. 앱 설정에서 설치하세요.',
  },
  ar: {
    installed: 'حدّث وكيل البلوتوث الخاص بالسرير نفسه إلى البرنامج الثابت {version}.',
    news: 'صدر البرنامج الثابت {version} لوكيل البلوتوث الخاص بالسرير. افتح إعدادات التطبيق لتثبيته.',
  },
};

/**
 * The notification text in the user's language, with English as fallback.
 * `language` is what Homey says, and Homey says "nb" for Norwegian in places.
 */
function noticeFor(kind, version, language) {
  const code = String(language || '').toLowerCase().slice(0, 2);
  const texts = TEXTS[code === 'nb' || code === 'nn' ? 'no' : code] || TEXTS.en;
  const template = texts[kind] || TEXTS.en[kind];
  if (!template) return '';
  return template.replace('{version}', String(version === null || version === undefined ? '' : version));
}

module.exports = { noticeFor, TEXTS };
