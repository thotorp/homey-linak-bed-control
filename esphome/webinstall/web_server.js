// Tidies the board's own page, which the web server draws from entities alone:
// it has no link type, no way to show a note, and takes no custom HTML.
//
//   - A row whose value is an address becomes a link on its NAME, and the value
//     is hidden. The whole address wrapped over two lines was the untidiest
//     thing on the page, and nobody needs to read it to click it.
//   - The row listing the beds is drawn as a line per bed, the signal against
//     the name and the address and age underneath, the way the Homey app shows
//     the same thing.
//   - The page is shown in the language of the browser, or the one picked.
//
// Measured on the board on 2026-12-28: a row is <div class="entity-row"> with
// three children, the second the name and the third the value.
//
// The page's own framework keeps the value nodes updated, so they must not be
// written to: replacing one detaches its binding and the row then freezes on
// whatever was there at the time. Every rewrite here therefore hides the
// original node and draws a sibling next to it, rebuilt whenever the original
// changes. That mistake froze the bed list on its first value, with both beds
// reading "0s ago" minutes apart.
//
// Nothing here is required for the page to work. Every step sits in a try, and
// a step that fails leaves the row exactly as the web server drew it.
(() => {
  // The page is drawn from entity names, which ESPHome compiles in as fixed
  // strings: one firmware cannot carry thirteen of them without thirteen builds
  // per chip. So the names are translated here, in the browser, where it costs
  // the board nothing but the few kilobytes this file takes in flash. What the
  // Homey app reads over the API stays English, which is right: Homey shows its
  // own translated interface.
  //
  // Keyed on the English label, because that is what the page shows. A label
  // with no entry stays as it is.
  const LANGUAGES = { en: 'English', no: 'Norsk', ar: '\u0627\u0644\u0639\u0631\u0628\u064a\u0629', da: 'Dansk', de: 'Deutsch',
    es: 'Espa\u00f1ol', fr: 'Fran\u00e7ais', it: 'Italiano', ko: '\ud55c\uad6d\uc5b4', nl: 'Nederlands',
    pl: 'Polski', ru: '\u0420\u0443\u0441\u0441\u043a\u0438\u0439', sv: 'Svenska' };

  const TEXTS = {
    no: {
      "Debug Log": "Feilsøkingslogg",
      "Time": "Tid",
      "Level": "Nivå",
      "Tag": "Merkelapp",
      "Message": "Melding",
      "Update": "Oppdater",
      "OTA Update": "OTA-oppdatering",
      "PRESS": "TRYKK",
      "Sensor and Control": "Sensorer og kontroller",
      "Configuration": "Oppsett",
      "Diagnostic": "Diagnostikk",
      "Beds": "Senger",
      "Change WiFi network": "Bytt WiFi-nett",
      "Where things are": "Hvor ting ligger",
      "Bed Proxy Beds": "Senger",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "Firmwarefiler",
      "Bed Proxy Project Page": "Prosjektside",
      "Bed Proxy Homey App": "Homey-appen",
      "Bed Proxy Homey App (test build)": "Homey-appen (testbygg)",
      "Bed Proxy WiFi Help": "WiFi-hjelp",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Skal kortet over på et annet nett, koble det til en datamaskin og sett WiFi fra installasjonssiden. Er det lagrede nettet borte, åpner kortet hotspotet LINAK Bed Proxy Setup etter 90 s, og der velger du et nytt.",
      "Restart Bed Proxy": "Start proxyen på nytt",
      "Clear Bluetooth Cache": "Tøm Bluetooth-bufferen",
      "Bed Proxy WiFi Signal": "WiFi-signal",
      "Bed Proxy WiFi Network": "WiFi-nett",
      "Bed Proxy IP Address": "IP-adresse",
      "Bed Proxy Chip Temperature": "Brikketemperatur",
      "Bed Proxy Free Heap": "Ledig minne",
      "Bed Proxy Max Free Block": "Største ledige blokk",
      "Bed Proxy Uptime": "Oppetid",
      "ago": "siden",
    },
    nl: {
      "Debug Log": "Debuglogboek",
      "Time": "Tijd",
      "Level": "Niveau",
      "Tag": "Label",
      "Message": "Bericht",
      "Update": "Bijwerken",
      "OTA Update": "OTA-update",
      "PRESS": "DRUK",
      "Sensor and Control": "Sensoren en bediening",
      "Configuration": "Configuratie",
      "Diagnostic": "Diagnostiek",
      "Beds": "Bedden",
      "Change WiFi network": "Wifinetwerk wisselen",
      "Where things are": "Waar dingen staan",
      "Bed Proxy Beds": "Bedden",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "Firmwarebestanden",
      "Bed Proxy Project Page": "Projectpagina",
      "Bed Proxy Homey App": "Homey-app",
      "Bed Proxy Homey App (test build)": "Homey-app (testbuild)",
      "Bed Proxy WiFi Help": "Wifihulp",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Wil je het bord op een ander netwerk zetten, sluit het dan aan op een computer en stel wifi in via de installatiepagina. Is het opgeslagen netwerk weg, dan opent het bord na 90 s de hotspot LINAK Bed Proxy Setup, waar je een nieuw netwerk kiest.",
      "Restart Bed Proxy": "Proxy herstarten",
      "Clear Bluetooth Cache": "Bluetooth-cache wissen",
      "Bed Proxy WiFi Signal": "Wifisignaal",
      "Bed Proxy WiFi Network": "Wifinetwerk",
      "Bed Proxy IP Address": "IP-adres",
      "Bed Proxy Chip Temperature": "Chiptemperatuur",
      "Bed Proxy Free Heap": "Vrij geheugen",
      "Bed Proxy Max Free Block": "Grootste vrije blok",
      "Bed Proxy Uptime": "Bedrijfstijd",
      "ago": "geleden",
    },
    de: {
      "Debug Log": "Debug-Protokoll",
      "Time": "Zeit",
      "Level": "Stufe",
      "Tag": "Kennung",
      "Message": "Meldung",
      "Update": "Aktualisieren",
      "OTA Update": "OTA-Update",
      "PRESS": "DRÜCKEN",
      "Sensor and Control": "Sensoren und Steuerung",
      "Configuration": "Konfiguration",
      "Diagnostic": "Diagnose",
      "Beds": "Betten",
      "Change WiFi network": "WLAN wechseln",
      "Where things are": "Wo was liegt",
      "Bed Proxy Beds": "Betten",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "Firmwaredateien",
      "Bed Proxy Project Page": "Projektseite",
      "Bed Proxy Homey App": "Homey-App",
      "Bed Proxy Homey App (test build)": "Homey-App (Testbuild)",
      "Bed Proxy WiFi Help": "WLAN-Hilfe",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Soll die Platine in ein anderes Netz, schließe sie an einen Computer an und richte das WLAN über die Installationsseite ein. Ist das gespeicherte Netz weg, öffnet sie nach 90 s den Hotspot LINAK Bed Proxy Setup, wo du ein neues auswählst.",
      "Restart Bed Proxy": "Proxy neu starten",
      "Clear Bluetooth Cache": "Bluetooth-Cache leeren",
      "Bed Proxy WiFi Signal": "WLAN-Signal",
      "Bed Proxy WiFi Network": "WLAN-Netz",
      "Bed Proxy IP Address": "IP-Adresse",
      "Bed Proxy Chip Temperature": "Chiptemperatur",
      "Bed Proxy Free Heap": "Freier Speicher",
      "Bed Proxy Max Free Block": "Größter freier Block",
      "Bed Proxy Uptime": "Laufzeit",
      "ago": "her",
    },
    fr: {
      "Debug Log": "Journal de débogage",
      "Time": "Heure",
      "Level": "Niveau",
      "Tag": "Étiquette",
      "Message": "Message",
      "Update": "Mettre à jour",
      "OTA Update": "Mise à jour OTA",
      "PRESS": "APPUYER",
      "Sensor and Control": "Capteurs et commandes",
      "Configuration": "Configuration",
      "Diagnostic": "Diagnostic",
      "Beds": "Lits",
      "Change WiFi network": "Changer de réseau Wi-Fi",
      "Where things are": "Où se trouvent les choses",
      "Bed Proxy Beds": "Lits",
      "Bed Proxy Firmware": "Micrologiciel",
      "Bed Proxy Firmware Files": "Fichiers du micrologiciel",
      "Bed Proxy Project Page": "Page du projet",
      "Bed Proxy Homey App": "Application Homey",
      "Bed Proxy Homey App (test build)": "Application Homey (version de test)",
      "Bed Proxy WiFi Help": "Aide Wi-Fi",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Pour passer la carte sur un autre réseau, branchez-la à un ordinateur et réglez le Wi-Fi depuis la page d'installation. Si le réseau enregistré a disparu, la carte ouvre après 90 s le point d'accès LINAK Bed Proxy Setup, où vous en choisissez un autre.",
      "Restart Bed Proxy": "Redémarrer le proxy",
      "Clear Bluetooth Cache": "Vider le cache Bluetooth",
      "Bed Proxy WiFi Signal": "Signal Wi-Fi",
      "Bed Proxy WiFi Network": "Réseau Wi-Fi",
      "Bed Proxy IP Address": "Adresse IP",
      "Bed Proxy Chip Temperature": "Température de la puce",
      "Bed Proxy Free Heap": "Mémoire libre",
      "Bed Proxy Max Free Block": "Plus grand bloc libre",
      "Bed Proxy Uptime": "Durée de fonctionnement",
      "ago": "",
    },
    it: {
      "Debug Log": "Log di debug",
      "Time": "Ora",
      "Level": "Livello",
      "Tag": "Etichetta",
      "Message": "Messaggio",
      "Update": "Aggiorna",
      "OTA Update": "Aggiornamento OTA",
      "PRESS": "PREMI",
      "Sensor and Control": "Sensori e controlli",
      "Configuration": "Configurazione",
      "Diagnostic": "Diagnostica",
      "Beds": "Letti",
      "Change WiFi network": "Cambia rete Wi-Fi",
      "Where things are": "Dove si trovano le cose",
      "Bed Proxy Beds": "Letti",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "File del firmware",
      "Bed Proxy Project Page": "Pagina del progetto",
      "Bed Proxy Homey App": "App Homey",
      "Bed Proxy Homey App (test build)": "App Homey (build di prova)",
      "Bed Proxy WiFi Help": "Guida Wi-Fi",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Per spostare la scheda su un'altra rete, collegala a un computer e imposta il Wi-Fi dalla pagina di installazione. Se la rete salvata non c'è più, dopo 90 s la scheda apre l'hotspot LINAK Bed Proxy Setup, dove puoi sceglierne una nuova.",
      "Restart Bed Proxy": "Riavvia il proxy",
      "Clear Bluetooth Cache": "Svuota la cache Bluetooth",
      "Bed Proxy WiFi Signal": "Segnale Wi-Fi",
      "Bed Proxy WiFi Network": "Rete Wi-Fi",
      "Bed Proxy IP Address": "Indirizzo IP",
      "Bed Proxy Chip Temperature": "Temperatura del chip",
      "Bed Proxy Free Heap": "Memoria libera",
      "Bed Proxy Max Free Block": "Blocco libero più grande",
      "Bed Proxy Uptime": "Tempo di attività",
      "ago": "fa",
    },
    es: {
      "Debug Log": "Registro de depuración",
      "Time": "Hora",
      "Level": "Nivel",
      "Tag": "Etiqueta",
      "Message": "Mensaje",
      "Update": "Actualizar",
      "OTA Update": "Actualización OTA",
      "PRESS": "PULSAR",
      "Sensor and Control": "Sensores y controles",
      "Configuration": "Configuración",
      "Diagnostic": "Diagnóstico",
      "Beds": "Camas",
      "Change WiFi network": "Cambiar red Wi-Fi",
      "Where things are": "Dónde está cada cosa",
      "Bed Proxy Beds": "Camas",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "Archivos de firmware",
      "Bed Proxy Project Page": "Página del proyecto",
      "Bed Proxy Homey App": "Aplicación Homey",
      "Bed Proxy Homey App (test build)": "Aplicación Homey (versión de prueba)",
      "Bed Proxy WiFi Help": "Ayuda Wi-Fi",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Para pasar la placa a otra red, conéctala a un ordenador y configura el Wi-Fi desde la página de instalación. Si la red guardada ha desaparecido, la placa abre tras 90 s el punto de acceso LINAK Bed Proxy Setup, donde puedes elegir otra.",
      "Restart Bed Proxy": "Reiniciar el proxy",
      "Clear Bluetooth Cache": "Vaciar la caché Bluetooth",
      "Bed Proxy WiFi Signal": "Señal Wi-Fi",
      "Bed Proxy WiFi Network": "Red Wi-Fi",
      "Bed Proxy IP Address": "Dirección IP",
      "Bed Proxy Chip Temperature": "Temperatura del chip",
      "Bed Proxy Free Heap": "Memoria libre",
      "Bed Proxy Max Free Block": "Mayor bloque libre",
      "Bed Proxy Uptime": "Tiempo encendido",
      "ago": "",
    },
    pl: {
      "Debug Log": "Dziennik debugowania",
      "Time": "Czas",
      "Level": "Poziom",
      "Tag": "Znacznik",
      "Message": "Komunikat",
      "Update": "Aktualizuj",
      "OTA Update": "Aktualizacja OTA",
      "PRESS": "NACIŚNIJ",
      "Sensor and Control": "Czujniki i sterowanie",
      "Configuration": "Konfiguracja",
      "Diagnostic": "Diagnostyka",
      "Beds": "Łóżka",
      "Change WiFi network": "Zmień sieć Wi-Fi",
      "Where things are": "Gdzie co jest",
      "Bed Proxy Beds": "Łóżka",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "Pliki firmware",
      "Bed Proxy Project Page": "Strona projektu",
      "Bed Proxy Homey App": "Aplikacja Homey",
      "Bed Proxy Homey App (test build)": "Aplikacja Homey (wersja testowa)",
      "Bed Proxy WiFi Help": "Pomoc Wi-Fi",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Aby przenieść płytkę do innej sieci, podłącz ją do komputera i ustaw Wi-Fi na stronie instalacji. Jeśli zapisanej sieci już nie ma, płytka po 90 s otworzy hotspot LINAK Bed Proxy Setup, gdzie wybierzesz nową.",
      "Restart Bed Proxy": "Uruchom proxy ponownie",
      "Clear Bluetooth Cache": "Wyczyść pamięć Bluetooth",
      "Bed Proxy WiFi Signal": "Sygnał Wi-Fi",
      "Bed Proxy WiFi Network": "Sieć Wi-Fi",
      "Bed Proxy IP Address": "Adres IP",
      "Bed Proxy Chip Temperature": "Temperatura układu",
      "Bed Proxy Free Heap": "Wolna pamięć",
      "Bed Proxy Max Free Block": "Największy wolny blok",
      "Bed Proxy Uptime": "Czas działania",
      "ago": "temu",
    },
    da: {
      "Debug Log": "Fejlsøgningslog",
      "Time": "Tid",
      "Level": "Niveau",
      "Tag": "Mærke",
      "Message": "Besked",
      "Update": "Opdater",
      "OTA Update": "OTA-opdatering",
      "PRESS": "TRYK",
      "Sensor and Control": "Sensorer og betjening",
      "Configuration": "Opsætning",
      "Diagnostic": "Diagnostik",
      "Beds": "Senge",
      "Change WiFi network": "Skift Wi-Fi-net",
      "Where things are": "Hvor tingene ligger",
      "Bed Proxy Beds": "Senge",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "Firmwarefiler",
      "Bed Proxy Project Page": "Projektside",
      "Bed Proxy Homey App": "Homey-appen",
      "Bed Proxy Homey App (test build)": "Homey-appen (testbuild)",
      "Bed Proxy WiFi Help": "Wi-Fi-hjælp",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Skal printet over på et andet net, så slut det til en computer og indstil Wi-Fi fra installationssiden. Er det gemte net væk, åbner printet hotspottet LINAK Bed Proxy Setup efter 90 s, hvor du vælger et nyt.",
      "Restart Bed Proxy": "Genstart proxyen",
      "Clear Bluetooth Cache": "Ryd Bluetooth-cachen",
      "Bed Proxy WiFi Signal": "Wi-Fi-signal",
      "Bed Proxy WiFi Network": "Wi-Fi-net",
      "Bed Proxy IP Address": "IP-adresse",
      "Bed Proxy Chip Temperature": "Chiptemperatur",
      "Bed Proxy Free Heap": "Ledig hukommelse",
      "Bed Proxy Max Free Block": "Største ledige blok",
      "Bed Proxy Uptime": "Oppetid",
      "ago": "siden",
    },
    sv: {
      "Debug Log": "Felsökningslogg",
      "Time": "Tid",
      "Level": "Nivå",
      "Tag": "Tagg",
      "Message": "Meddelande",
      "Update": "Uppdatera",
      "OTA Update": "OTA-uppdatering",
      "PRESS": "TRYCK",
      "Sensor and Control": "Sensorer och kontroller",
      "Configuration": "Konfiguration",
      "Diagnostic": "Diagnostik",
      "Beds": "Sängar",
      "Change WiFi network": "Byt Wi-Fi-nät",
      "Where things are": "Var saker finns",
      "Bed Proxy Beds": "Sängar",
      "Bed Proxy Firmware": "Firmware",
      "Bed Proxy Firmware Files": "Firmwarefiler",
      "Bed Proxy Project Page": "Projektsida",
      "Bed Proxy Homey App": "Homey-appen",
      "Bed Proxy Homey App (test build)": "Homey-appen (testbygge)",
      "Bed Proxy WiFi Help": "Wi-Fi-hjälp",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Ska kortet över till ett annat nät, anslut det till en dator och ställ in Wi-Fi från installationssidan. Är det sparade nätet borta öppnar kortet hotspotten LINAK Bed Proxy Setup efter 90 s, där du väljer ett nytt.",
      "Restart Bed Proxy": "Starta om proxyn",
      "Clear Bluetooth Cache": "Töm Bluetooth-cachen",
      "Bed Proxy WiFi Signal": "Wi-Fi-signal",
      "Bed Proxy WiFi Network": "Wi-Fi-nät",
      "Bed Proxy IP Address": "IP-adress",
      "Bed Proxy Chip Temperature": "Chiptemperatur",
      "Bed Proxy Free Heap": "Ledigt minne",
      "Bed Proxy Max Free Block": "Största lediga block",
      "Bed Proxy Uptime": "Drifttid",
      "ago": "sedan",
    },
    ru: {
      "Debug Log": "Журнал отладки",
      "Time": "Время",
      "Level": "Уровень",
      "Tag": "Метка",
      "Message": "Сообщение",
      "Update": "Обновить",
      "OTA Update": "Обновление OTA",
      "PRESS": "НАЖАТЬ",
      "Sensor and Control": "Датчики и управление",
      "Configuration": "Настройки",
      "Diagnostic": "Диагностика",
      "Beds": "Кровати",
      "Change WiFi network": "Сменить сеть Wi-Fi",
      "Where things are": "Где что находится",
      "Bed Proxy Beds": "Кровати",
      "Bed Proxy Firmware": "Прошивка",
      "Bed Proxy Firmware Files": "Файлы прошивки",
      "Bed Proxy Project Page": "Страница проекта",
      "Bed Proxy Homey App": "Приложение Homey",
      "Bed Proxy Homey App (test build)": "Приложение Homey (тестовая сборка)",
      "Bed Proxy WiFi Help": "Справка по Wi-Fi",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "Чтобы перевести плату в другую сеть, подключите её к компьютеру и настройте Wi-Fi на странице установки. Если сохранённой сети больше нет, через 90 с плата откроет точку доступа LINAK Bed Proxy Setup, где можно выбрать новую.",
      "Restart Bed Proxy": "Перезапустить прокси",
      "Clear Bluetooth Cache": "Очистить кэш Bluetooth",
      "Bed Proxy WiFi Signal": "Сигнал Wi-Fi",
      "Bed Proxy WiFi Network": "Сеть Wi-Fi",
      "Bed Proxy IP Address": "IP-адрес",
      "Bed Proxy Chip Temperature": "Температура чипа",
      "Bed Proxy Free Heap": "Свободная память",
      "Bed Proxy Max Free Block": "Наибольший свободный блок",
      "Bed Proxy Uptime": "Время работы",
      "ago": "назад",
    },
    ko: {
      "Debug Log": "디버그 로그",
      "Time": "시간",
      "Level": "레벨",
      "Tag": "태그",
      "Message": "메시지",
      "Update": "업데이트",
      "OTA Update": "OTA 업데이트",
      "PRESS": "누르기",
      "Sensor and Control": "센서 및 제어",
      "Configuration": "구성",
      "Diagnostic": "진단",
      "Beds": "침대",
      "Change WiFi network": "Wi-Fi 네트워크 변경",
      "Where things are": "자료 위치",
      "Bed Proxy Beds": "침대",
      "Bed Proxy Firmware": "펌웨어",
      "Bed Proxy Firmware Files": "펌웨어 파일",
      "Bed Proxy Project Page": "프로젝트 페이지",
      "Bed Proxy Homey App": "Homey 앱",
      "Bed Proxy Homey App (test build)": "Homey 앱 (테스트 빌드)",
      "Bed Proxy WiFi Help": "Wi-Fi 도움말",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "보드를 다른 네트워크로 옮기려면 컴퓨터에 연결하고 설치 페이지에서 Wi-Fi를 설정하세요. 저장된 네트워크가 없어졌다면 보드가 90초 후 LINAK Bed Proxy Setup 핫스팟을 열고, 거기서 새 네트워크를 선택할 수 있습니다.",
      "Restart Bed Proxy": "프록시 재시작",
      "Clear Bluetooth Cache": "블루투스 캐시 지우기",
      "Bed Proxy WiFi Signal": "Wi-Fi 신호",
      "Bed Proxy WiFi Network": "Wi-Fi 네트워크",
      "Bed Proxy IP Address": "IP 주소",
      "Bed Proxy Chip Temperature": "칩 온도",
      "Bed Proxy Free Heap": "여유 메모리",
      "Bed Proxy Max Free Block": "최대 여유 블록",
      "Bed Proxy Uptime": "가동 시간",
      "ago": "전",
    },
    ar: {
      "Debug Log": "سجل التصحيح",
      "Time": "الوقت",
      "Level": "المستوى",
      "Tag": "الوسم",
      "Message": "الرسالة",
      "Update": "تحديث",
      "OTA Update": "تحديث OTA",
      "PRESS": "اضغط",
      "Sensor and Control": "المستشعرات والتحكم",
      "Configuration": "الإعدادات",
      "Diagnostic": "التشخيص",
      "Beds": "الأسرّة",
      "Change WiFi network": "تبديل شبكة الواي فاي",
      "Where things are": "أين تجد الأشياء",
      "Bed Proxy Beds": "الأسرّة",
      "Bed Proxy Firmware": "البرنامج الثابت",
      "Bed Proxy Firmware Files": "ملفات البرنامج الثابت",
      "Bed Proxy Project Page": "صفحة المشروع",
      "Bed Proxy Homey App": "تطبيق Homey",
      "Bed Proxy Homey App (test build)": "تطبيق Homey (نسخة تجريبية)",
      "Bed Proxy WiFi Help": "مساعدة الواي فاي",
      "To move the board to another network, plug it into a computer and set WiFi from the install page. If the saved network is gone, the board opens the hotspot LINAK Bed Proxy Setup after 90 s, where you can pick a new one.": "لنقل اللوحة إلى شبكة أخرى، صِلها بحاسوب واضبط الواي فاي من صفحة التثبيت. وإذا لم تعد الشبكة المحفوظة موجودة، تفتح اللوحة بعد 90 ثانية نقطة الاتصال LINAK Bed Proxy Setup، حيث يمكنك اختيار شبكة جديدة.",
      "Restart Bed Proxy": "إعادة تشغيل الوكيل",
      "Clear Bluetooth Cache": "مسح ذاكرة البلوتوث",
      "Bed Proxy WiFi Signal": "إشارة الواي فاي",
      "Bed Proxy WiFi Network": "شبكة الواي فاي",
      "Bed Proxy IP Address": "عنوان IP",
      "Bed Proxy Chip Temperature": "حرارة الشريحة",
      "Bed Proxy Free Heap": "الذاكرة الحرة",
      "Bed Proxy Max Free Block": "أكبر كتلة حرة",
      "Bed Proxy Uptime": "مدة التشغيل",
      "ago": "مضت",
    },
  };

  const chosen = () => {
    try {
      const saved = localStorage.getItem('bedProxyLang');
      if (saved && (saved === 'en' || TEXTS[saved])) return saved;
    } catch (error) { /* a session is enough */ }
    const tag = String(navigator.language || 'en').toLowerCase().slice(0, 2);
    const mapped = (tag === 'nb' || tag === 'nn') ? 'no' : tag;
    return TEXTS[mapped] ? mapped : 'en';
  };

  let language = chosen();
  const say = (english) => {
    const table = TEXTS[language];
    // An empty string is an answer, not a miss: French and Spanish put no word
    // after the age at all. Falsy checks would send it back to English.
    return table && Object.prototype.hasOwnProperty.call(table, english) ? table[english] : english;
  };

  const MIRROR = 'data-tidied';
  const BEDS = 'Bed Proxy Beds';
  const HELP = 'Bed Proxy WiFi Help';
  const BED = /^(.*?) (-?\d+) dBm, (\S+) ago \((.*)\)$/;
  const ADDRESS = /^https?:\/\/\S+$/;

  // The value node the framework owns. Read it, never the whole cell: once we
  // have drawn a sibling next to it, the cell's text is the original and ours
  // run together, which matches nothing and froze the language switch.
  const sourceOf = (cell) =>
    Array.prototype.find.call(cell.children, (c) => !c.hasAttribute(MIRROR)) || null;

  const valueOf = (cell) => {
    const source = sourceOf(cell);
    return source ? source.textContent.trim() : '';
  };

  // The source, and a sibling of ours to draw into.
  const mirrorOf = (cell) => {
    const source = sourceOf(cell);
    if (!source) return null;
    const value = source.textContent.trim();
    if (!value) return null;

    let mirror = Array.prototype.find.call(cell.children, (c) => c.hasAttribute(MIRROR));
    if (!mirror) {
      mirror = document.createElement('div');
      mirror.setAttribute(MIRROR, '');
      // The cell is a flex row with space-between, and the hidden original takes
      // no part in it. Alone in there, ours would sit at the left edge.
      mirror.style.marginLeft = 'auto';
      cell.appendChild(mirror);
    }
    source.style.display = 'none';
    // The language is part of the key: switching it has to redraw
    // everything already drawn, and this is what makes it.
    if (mirror.getAttribute(MIRROR) === language + '\n' + value) return null;
    mirror.setAttribute(MIRROR, language + '\n' + value);
    mirror.textContent = '';
    return { mirror, value };
  };

  const linkTo = (address, text) => {
    const anchor = document.createElement('a');
    anchor.href = address;
    anchor.textContent = text;
    anchor.title = address;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    return anchor;
  };

  const drawAddress = (nameCell, cell, address) => {
    // The value is dropped, not shortened. Even the host alone said nothing:
    // two of these rows would both have read "homey.app", and the name already
    // says which is which.
    mirrorOf(cell);

    // The name is the easy thing to hit, so that is what the link is on.
    const english = nameCell.getAttribute(ENGLISH) || nameCell.textContent.trim();
    nameCell.setAttribute(ENGLISH, english);
    if (nameCell.getAttribute(MIRROR) !== language + '\n' + address) {
      nameCell.setAttribute(MIRROR, language + '\n' + address);
      nameCell.textContent = '';
      nameCell.appendChild(linkTo(address, say(english)));
    }
  };

  // A value the firmware publishes in English and the table knows: the note on
  // how to change the WiFi network.
  const drawValue = (cell) => {
    const english = valueOf(cell);
    if (!english) return;

    // No translation, which is what English is: anything we drew here has to
    // go and the original be shown again. Without this, switching back left
    // the previous language standing.
    if (say(english) === english) {
      const stale = Array.prototype.find.call(cell.children, (c) => c.hasAttribute(MIRROR));
      if (stale) {
        stale.remove();
        const source = sourceOf(cell);
        if (source) source.style.display = '';
      }
      return;
    }

    const drawn = mirrorOf(cell);
    if (!drawn) return;
    drawn.mirror.style.textAlign = 'right';
    drawn.mirror.textContent = say(drawn.value);
  };

  const drawBeds = (cell) => {
    const drawn = mirrorOf(cell);
    if (!drawn) return;
    drawn.mirror.style.textAlign = 'right';

    for (const part of drawn.value.split(' | ')) {
      const found = BED.exec(part);
      const line = document.createElement('div');
      line.style.marginTop = '6px';
      if (!found) {
        line.textContent = part;
      } else {
        const top = document.createElement('div');
        top.textContent = found[1] + '\u2003' + found[2] + ' dBm';
        const under = document.createElement('div');
        const word = say('ago');
        under.textContent = found[4] + ' \u00b7 ' + found[3] + (word ? ' ' + word : '');
        under.style.opacity = '0.65';
        under.style.fontSize = '0.85em';
        line.appendChild(top);
        line.appendChild(under);
      }
      drawn.mirror.appendChild(line);
    }
  };

  // The English name is kept on the element: once the shown text is
  // translated it can no longer say which row this is.
  const ENGLISH = 'data-english';

  const label = (el) => {
    let english = el.getAttribute(ENGLISH);
    if (english === null) {
      english = el.textContent.trim();
      el.setAttribute(ENGLISH, english);
    }
    const shown = say(english);
    // Written only when it differs, so the framework is not fought every pass.
    if (el.textContent.trim() !== shown) el.textContent = shown;
    return english;
  };

  const tidy = (root) => {
    if (!root || !root.querySelectorAll) return;

    for (const header of root.querySelectorAll('.tab-header')) {
      try {
        label(header);
      } catch (error) {
        // That heading stays English, which is what it was.
      }
    }

    // The column headings of the log table, which are plain divs in a row of
    // their own rather than table cells.
    for (const cell of root.querySelectorAll('.thead > div')) {
      try {
        label(cell);
      } catch (error) {
        // That column keeps its English heading.
      }
    }

    // The buttons the page draws itself: PRESS on each action row, and Update
    // under the firmware upload. "Choose file" next to it belongs to the
    // browser and follows its own language, not ours.
    for (const button of root.querySelectorAll('button')) {
      try {
        label(button);
      } catch (error) {
        // That button keeps the word it had.
      }
    }
    for (const field of root.querySelectorAll('input[type="submit"]')) {
      try {
        let english = field.getAttribute(ENGLISH);
        if (english === null) {
          english = field.value;
          field.setAttribute(ENGLISH, english);
        }
        if (field.value !== say(english)) field.value = say(english);
      } catch (error) {
        // Same as above.
      }
    }

    for (const row of root.querySelectorAll('.entity-row')) {
      try {
        const cells = row.children;
        if (cells.length < 3) continue;
        const name = cells[1].querySelector('a')
          ? cells[1].getAttribute(ENGLISH) || cells[1].textContent.trim()
          : label(cells[1]);
        const value = valueOf(cells[2]);
        if (name === BEDS || name.endsWith(BEDS)) drawBeds(cells[2]);
        else if (ADDRESS.test(value)) drawAddress(cells[1], cells[2], value);
        // Only the help text. A network that happens to be called "Time" is a
        // name, not a word to translate.
        else if (name === HELP || name.endsWith(HELP)) drawValue(cells[2]);
      } catch (error) {
        // That row stays as it was drawn; the others are still worth trying.
      }
    }

    for (const element of root.querySelectorAll('*')) {
      if (!element.shadowRoot) continue;
      watch(element.shadowRoot);
      tidy(element.shadowRoot);
    }
  };

  // A MutationObserver does NOT cross a shadow boundary, and this page draws
  // everything inside one. Watching only the document therefore never fires,
  // which left every row untouched. Each shadow root is watched as it is found.
  const watched = new WeakSet();
  const watch = (root) => {
    if (watched.has(root)) return;
    watched.add(root);
    try {
      new MutationObserver(() => run()).observe(root, { childList: true, subtree: true });
    } catch (error) {
      // The timer below still covers it.
    }
  };

  // In the page's own header, under the title. Fixed in the corner put it on
  // top of the theme toggle and the heartbeat, which live up there already.
  //
  // The header is inside the shadow root, so document.getElementById cannot see
  // what we put there; the marker attribute is how we find it again. The
  // framework redraws the header, so this is checked on every pass.
  const PICKER = 'data-bed-proxy-language';

  const headerOf = (root) => {
    const header = root.querySelector('header');
    if (header) return header;
    for (const element of root.querySelectorAll('*')) {
      if (!element.shadowRoot) continue;
      const found = headerOf(element.shadowRoot);
      if (found) return found;
    }
    return null;
  };

  const addPicker = () => {
    const header = headerOf(document.body) || document.body;
    if (header.querySelector(`[${PICKER}]`)) return;

    const picker = document.createElement('select');
    picker.setAttribute(PICKER, '');
    picker.style.cssText = 'display:block;margin:10px auto 2px;font-size:12px;'
      + 'padding:3px 8px;border-radius:6px;border:1px solid rgba(128,128,128,0.5);'
      + 'background:transparent;color:inherit;';
    for (const code of Object.keys(LANGUAGES)) {
      if (code !== 'en' && !TEXTS[code]) continue;
      const option = document.createElement('option');
      option.value = code;
      option.textContent = LANGUAGES[code];
      picker.appendChild(option);
    }
    picker.value = language;
    picker.addEventListener('change', () => {
      language = picker.value;
      try {
        localStorage.setItem('bedProxyLang', language);
      } catch (error) { /* the choice lasts this visit */ }
      run();
    });
    header.appendChild(picker);
  };

  const run = () => {
    try {
      tidy(document.body);
      addPicker();
    } catch (error) {
      // The page is unchanged, which is a fine place to end up.
    }
  };

  try {
    run();
    // The page renders after this script loads, so the first pass finds nothing
    // and has to be repeated. The observers above take over once the shadow
    // roots exist; this timer is what gets us there, and what covers a render
    // that replaces a whole root at once.
    watch(document.documentElement);
    setInterval(run, 2000);
  } catch (error) {
    // Without this the page is as the web server drew it, not broken.
  }
})();
