'use strict';

// Everything the app says to the user from code: errors on a button or a Flow
// card, and the text in the Flow tags. The settings page and the pairing views
// carry their own tables, and firmware-notices.js has the timeline messages.
//
// The log stays in English. An error is therefore created in English, tagged
// with the key of its translation, and only turned into the user's language at
// the point where it leaves the app, see `localize`.

const LANGUAGES = Object.freeze(['en', 'no', 'da', 'sv', 'de', 'nl', 'fr', 'it', 'es', 'pl', 'ru', 'ko', 'ar']);

const TEXTS = Object.freeze({
  // --- Setup
  noProxy: {
    en: 'No Bluetooth proxy address is set. Open the app settings and enter the address of the ESP32 running ESPHome.',
    no: 'Adressen til Bluetooth-proxyen er ikke satt. Åpne appinnstillingene og skriv inn adressen til ESP32-kortet som kjører ESPHome.',
    da: 'Adressen på Bluetooth-proxyen er ikke angivet. Åbn appindstillingerne, og skriv adressen på det ESP32-print, der kører ESPHome.',
    sv: 'Adressen till Bluetooth-proxyn är inte angiven. Öppna appinställningarna och skriv in adressen till ESP32-kortet som kör ESPHome.',
    de: 'Es ist keine Adresse für den Bluetooth-Proxy eingetragen. Öffne die App-Einstellungen und gib die Adresse des ESP32 mit ESPHome ein.',
    nl: 'Er is geen adres voor de bluetooth-proxy ingesteld. Open de app-instellingen en vul het adres in van de ESP32 waarop ESPHome draait.',
    fr: 'Aucune adresse de proxy Bluetooth n\'est définie. Ouvrez les réglages de l\'application et saisissez l\'adresse de l\'ESP32 qui exécute ESPHome.',
    it: 'Non è impostato alcun indirizzo per il proxy Bluetooth. Apri le impostazioni dell\'app e inserisci l\'indirizzo dell\'ESP32 con ESPHome.',
    es: 'No hay ninguna dirección del proxy Bluetooth. Abre los ajustes de la aplicación e introduce la dirección del ESP32 con ESPHome.',
    pl: 'Nie ustawiono adresu proxy Bluetooth. Otwórz ustawienia aplikacji i wpisz adres ESP32 z ESPHome.',
    ru: 'Адрес Bluetooth-прокси не задан. Откройте настройки приложения и введите адрес ESP32 с ESPHome.',
    ko: '블루투스 프록시 주소가 설정되지 않았습니다. 앱 설정을 열어 ESPHome을 실행하는 ESP32의 주소를 입력하세요.',
    ar: 'لم يتم تعيين عنوان وكيل البلوتوث. افتح إعدادات التطبيق وأدخل عنوان لوحة ESP32 التي تشغّل ESPHome.',
  },
  badAddress: {
    en: 'That address does not look valid.',
    no: 'Adressen ser ikke gyldig ut.',
    da: 'Adressen ser ikke gyldig ud.',
    sv: 'Adressen ser inte giltig ut.',
    de: 'Diese Adresse sieht nicht gültig aus.',
    nl: 'Dat adres lijkt niet geldig.',
    fr: 'Cette adresse ne semble pas valide.',
    it: 'Questo indirizzo non sembra valido.',
    es: 'Esa dirección no parece válida.',
    pl: 'Ten adres nie wygląda na prawidłowy.',
    ru: 'Похоже, адрес указан неверно.',
    ko: '주소가 올바르지 않은 것 같습니다.',
    ar: 'لا يبدو هذا العنوان صالحًا.',
  },
  badPort: {
    en: 'That port does not look valid.',
    no: 'Porten ser ikke gyldig ut.',
    da: 'Porten ser ikke gyldig ud.',
    sv: 'Porten ser inte giltig ut.',
    de: 'Dieser Port sieht nicht gültig aus.',
    nl: 'Die poort lijkt niet geldig.',
    fr: 'Ce port ne semble pas valide.',
    it: 'Questa porta non sembra valida.',
    es: 'Ese puerto no parece válido.',
    pl: 'Ten port nie wygląda na prawidłowy.',
    ru: 'Похоже, порт указан неверно.',
    ko: '포트가 올바르지 않은 것 같습니다.',
    ar: 'لا يبدو هذا المنفذ صالحًا.',
  },
  badKey: {
    en: 'That does not look like an ESPHome encryption key. It is 32 bytes of base64, as in the api: encryption: key: line.',
    no: 'Dette ser ikke ut som en ESPHome-krypteringsnøkkel. Den er 32 byte i base64, som på linjen api: encryption: key:.',
    da: 'Det ligner ikke en ESPHome-krypteringsnøgle. Den er 32 byte i base64, som på linjen api: encryption: key:.',
    sv: 'Det ser inte ut som en ESPHome-krypteringsnyckel. Den är 32 byte i base64, som på raden api: encryption: key:.',
    de: 'Das sieht nicht nach einem ESPHome-Schlüssel aus. Er besteht aus 32 Byte in Base64, wie in der Zeile api: encryption: key:.',
    nl: 'Dat lijkt geen ESPHome-sleutel. Die bestaat uit 32 bytes in base64, zoals op de regel api: encryption: key:.',
    fr: 'Cela ne ressemble pas à une clé de chiffrement ESPHome. Elle fait 32 octets en base64, comme sur la ligne api: encryption: key:.',
    it: 'Non sembra una chiave di cifratura ESPHome. È di 32 byte in base64, come nella riga api: encryption: key:.',
    es: 'Eso no parece una clave de cifrado de ESPHome. Son 32 bytes en base64, como en la línea api: encryption: key:.',
    pl: 'To nie wygląda na klucz szyfrowania ESPHome. Ma on 32 bajty w base64, jak w wierszu api: encryption: key:.',
    ru: 'Это не похоже на ключ шифрования ESPHome. Он состоит из 32 байт в base64, как в строке api: encryption: key:.',
    ko: 'ESPHome 암호화 키가 아닌 것 같습니다. api: encryption: key: 줄에 있는 것처럼 base64로 된 32바이트입니다.',
    ar: 'لا يبدو هذا مفتاح تشفير ESPHome. يتكوّن من 32 بايت بترميز base64، كما في السطر api: encryption: key:‎.',
  },
  noBeds: {
    en: 'No beds have been added.',
    no: 'Ingen senger er lagt til.',
    da: 'Der er ikke tilføjet nogen senge.',
    sv: 'Inga sängar har lagts till.',
    de: 'Es wurden keine Betten hinzugefügt.',
    nl: 'Er zijn geen bedden toegevoegd.',
    fr: 'Aucun lit n\'a été ajouté.',
    it: 'Non è stato aggiunto alcun letto.',
    es: 'No se ha añadido ninguna cama.',
    pl: 'Nie dodano żadnych łóżek.',
    ru: 'Кровати ещё не добавлены.',
    ko: '추가된 침대가 없습니다.',
    ar: 'لم تتم إضافة أي سرير.',
  },
  bedGone: {
    en: 'The bed this light belongs to is no longer paired.',
    no: 'Sengen dette lyset hører til, er ikke paret lenger.',
    da: 'Sengen, som dette lys hører til, er ikke længere parret.',
    sv: 'Sängen som den här lampan hör till är inte längre parkopplad.',
    de: 'Das Bett, zu dem dieses Licht gehört, ist nicht mehr gekoppelt.',
    nl: 'Het bed waar dit licht bij hoort, is niet meer gekoppeld.',
    fr: 'Le lit auquel appartient cette lumière n\'est plus associé.',
    it: 'Il letto a cui appartiene questa luce non è più associato.',
    es: 'La cama a la que pertenece esta luz ya no está emparejada.',
    pl: 'Łóżko, do którego należy to światło, nie jest już sparowane.',
    ru: 'Кровать, к которой относится эта подсветка, больше не привязана.',
    ko: '이 조명이 속한 침대가 더 이상 페어링되어 있지 않습니다.',
    ar: 'لم يعد السرير الذي تنتمي إليه هذه الإضاءة مقترنًا.',
  },

  // --- The proxy
  proxySilent: {
    en: 'The Bluetooth proxy did not answer. Check that it is powered and on the network.',
    no: 'Bluetooth-proxyen svarte ikke. Sjekk at den har strøm og er på nettet.',
    da: 'Bluetooth-proxyen svarede ikke. Tjek, at den har strøm og er på netværket.',
    sv: 'Bluetooth-proxyn svarade inte. Kontrollera att den har ström och är på nätverket.',
    de: 'Der Bluetooth-Proxy hat nicht geantwortet. Prüfe, ob er Strom hat und im Netzwerk ist.',
    nl: 'De bluetooth-proxy antwoordde niet. Controleer of hij stroom heeft en op het netwerk zit.',
    fr: 'Le proxy Bluetooth n\'a pas répondu. Vérifiez qu\'il est alimenté et connecté au réseau.',
    it: 'Il proxy Bluetooth non ha risposto. Controlla che sia alimentato e collegato alla rete.',
    es: 'El proxy Bluetooth no respondió. Comprueba que tenga corriente y esté en la red.',
    pl: 'Proxy Bluetooth nie odpowiedziało. Sprawdź, czy ma zasilanie i jest w sieci.',
    ru: 'Bluetooth-прокси не ответил. Проверьте, что он включён и подключён к сети.',
    ko: '블루투스 프록시가 응답하지 않았습니다. 전원이 켜져 있고 네트워크에 연결되어 있는지 확인하세요.',
    ar: 'لم يستجب وكيل البلوتوث. تأكد من أنه موصول بالكهرباء ومتصل بالشبكة.',
  },
  nothingAnswered: {
    en: 'Neither the bed nor the proxy answered. Check that the proxy is powered and on the network.',
    no: 'Verken sengen eller proxyen svarte. Sjekk at proxyen har strøm og er på nettet.',
    da: 'Hverken sengen eller proxyen svarede. Tjek, at proxyen har strøm og er på netværket.',
    sv: 'Varken sängen eller proxyn svarade. Kontrollera att proxyn har ström och är på nätverket.',
    de: 'Weder das Bett noch der Proxy hat geantwortet. Prüfe, ob der Proxy Strom hat und im Netzwerk ist.',
    nl: 'Noch het bed, noch de proxy antwoordde. Controleer of de proxy stroom heeft en op het netwerk zit.',
    fr: 'Ni le lit ni le proxy n\'ont répondu. Vérifiez que le proxy est alimenté et connecté au réseau.',
    it: 'Né il letto né il proxy hanno risposto. Controlla che il proxy sia alimentato e collegato alla rete.',
    es: 'Ni la cama ni el proxy respondieron. Comprueba que el proxy tenga corriente y esté en la red.',
    pl: 'Ani łóżko, ani proxy nie odpowiedziało. Sprawdź, czy proxy ma zasilanie i jest w sieci.',
    ru: 'Не ответили ни кровать, ни прокси. Проверьте, что прокси включён и подключён к сети.',
    ko: '침대와 프록시 모두 응답하지 않았습니다. 프록시의 전원이 켜져 있고 네트워크에 연결되어 있는지 확인하세요.',
    ar: 'لم يستجب السرير ولا الوكيل. تأكد من أن الوكيل موصول بالكهرباء ومتصل بالشبكة.',
  },
  proxyPlain: {
    en: 'The proxy answered in plaintext. If it does not use an encryption key, clear the key where you entered the proxy address.',
    no: 'Proxyen svarte uten kryptering. Bruker den ikke krypteringsnøkkel, må du tømme nøkkelen der proxy-adressen står.',
    da: 'Proxyen svarede uden kryptering. Bruger den ikke en krypteringsnøgle, skal du rydde nøglen dér, hvor proxy-adressen står.',
    sv: 'Proxyn svarade utan kryptering. Om den inte använder någon krypteringsnyckel tömmer du nyckeln där proxyadressen står.',
    de: 'Der Proxy hat unverschlüsselt geantwortet. Wenn er keinen Schlüssel verwendet, lösche den Schlüssel dort, wo auch die Proxy-Adresse steht.',
    nl: 'De proxy antwoordde zonder versleuteling. Gebruikt hij geen sleutel, wis de sleutel dan op de plek waar ook het proxyadres staat.',
    fr: 'Le proxy a répondu sans chiffrement. S\'il n\'utilise pas de clé, effacez-la à l\'endroit où se trouve l\'adresse du proxy.',
    it: 'Il proxy ha risposto senza cifratura. Se non usa una chiave, cancellala dove hai inserito l\'indirizzo del proxy.',
    es: 'El proxy respondió sin cifrado. Si no usa ninguna clave, bórrala en el mismo lugar que la dirección del proxy.',
    pl: 'Proxy odpowiedziało bez szyfrowania. Jeśli nie używa klucza, wyczyść go tam, gdzie podany jest adres proxy.',
    ru: 'Прокси ответил без шифрования. Если он не использует ключ, очистите ключ там же, где указан адрес прокси.',
    ko: '프록시가 암호화 없이 응답했습니다. 프록시가 키를 사용하지 않는다면 프록시 주소를 입력한 곳에서 암호화 키를 지우세요.',
    ar: 'استجاب الوكيل دون تشفير. إذا كان لا يستخدم مفتاح تشفير، فامسح المفتاح من المكان الذي أدخلت فيه عنوان الوكيل.',
  },
  proxyEncrypted: {
    en: 'This proxy uses API encryption. Enter its encryption key where you entered the proxy address.',
    no: 'Denne proxyen bruker API-kryptering. Skriv inn krypteringsnøkkelen samme sted som proxy-adressen.',
    da: 'Denne proxy bruger API-kryptering. Skriv krypteringsnøglen samme sted som proxy-adressen.',
    sv: 'Den här proxyn använder API-kryptering. Skriv in krypteringsnyckeln på samma ställe som proxyadressen.',
    de: 'Dieser Proxy verwendet API-Verschlüsselung. Gib den Schlüssel dort ein, wo auch die Proxy-Adresse steht.',
    nl: 'Deze proxy gebruikt API-versleuteling. Vul de sleutel in op dezelfde plek als het proxyadres.',
    fr: 'Ce proxy utilise le chiffrement de l\'API. Saisissez sa clé au même endroit que l\'adresse du proxy.',
    it: 'Questo proxy usa la cifratura API. Inserisci la chiave dove hai inserito l\'indirizzo del proxy.',
    es: 'Este proxy usa cifrado de API. Introduce su clave en el mismo lugar que la dirección del proxy.',
    pl: 'To proxy używa szyfrowania API. Wpisz klucz w tym samym miejscu co adres proxy.',
    ru: 'Этот прокси использует шифрование API. Введите ключ там же, где указан адрес прокси.',
    ko: '이 프록시는 API 암호화를 사용합니다. 프록시 주소를 입력한 곳에 암호화 키를 입력하세요.',
    ar: 'يستخدم هذا الوكيل تشفير API. أدخل مفتاح التشفير في المكان نفسه الذي أدخلت فيه عنوان الوكيل.',
  },
  wrongKey: {
    en: 'The proxy did not accept the encryption key. Check that it is the key from the api: encryption: line of the proxy.',
    no: 'Proxyen godtok ikke krypteringsnøkkelen. Sjekk at det er nøkkelen fra linja api: encryption: på proxyen.',
    da: 'Proxyen accepterede ikke krypteringsnøglen. Tjek, at det er nøglen fra linjen api: encryption: på proxyen.',
    sv: 'Proxyn godtog inte krypteringsnyckeln. Kontrollera att det är nyckeln från raden api: encryption: på proxyn.',
    de: 'Der Proxy hat den Schlüssel nicht akzeptiert. Prüfe, ob es der Schlüssel aus der Zeile api: encryption: des Proxys ist.',
    nl: 'De proxy accepteerde de sleutel niet. Controleer of het de sleutel uit de regel api: encryption: van de proxy is.',
    fr: 'Le proxy n\'a pas accepté la clé de chiffrement. Vérifiez que c\'est bien la clé de la ligne api: encryption: du proxy.',
    it: 'Il proxy non ha accettato la chiave di cifratura. Controlla che sia la chiave della riga api: encryption: del proxy.',
    es: 'El proxy no aceptó la clave de cifrado. Comprueba que sea la clave de la línea api: encryption: del proxy.',
    pl: 'Proxy nie przyjęło klucza szyfrowania. Sprawdź, czy to klucz z wiersza api: encryption: w proxy.',
    ru: 'Прокси не принял ключ шифрования. Проверьте, что это ключ из строки api: encryption: на прокси.',
    ko: '프록시가 암호화 키를 받아들이지 않았습니다. 프록시의 api: encryption: 줄에 있는 키가 맞는지 확인하세요.',
    ar: 'لم يقبل الوكيل مفتاح التشفير. تأكد من أنه المفتاح الموجود في سطر api: encryption: لدى الوكيل.',
  },
  notAProxy: {
    en: 'The Bluetooth proxy answered with something this app does not understand.',
    no: 'Bluetooth-proxyen svarte med noe appen ikke forstår.',
    da: 'Bluetooth-proxyen svarede med noget, appen ikke forstår.',
    sv: 'Bluetooth-proxyn svarade med något som appen inte förstår.',
    de: 'Der Bluetooth-Proxy hat etwas geantwortet, das die App nicht versteht.',
    nl: 'De bluetooth-proxy antwoordde met iets wat de app niet begrijpt.',
    fr: 'Le proxy Bluetooth a répondu quelque chose que l\'application ne comprend pas.',
    it: 'Il proxy Bluetooth ha risposto con qualcosa che l\'app non capisce.',
    es: 'El proxy Bluetooth respondió algo que la aplicación no entiende.',
    pl: 'Proxy Bluetooth odpowiedziało czymś, czego aplikacja nie rozumie.',
    ru: 'Bluetooth-прокси прислал ответ, который приложение не понимает.',
    ko: '블루투스 프록시가 앱이 이해할 수 없는 응답을 보냈습니다.',
    ar: 'أرسل وكيل البلوتوث ردًا لا يفهمه التطبيق.',
  },

  // --- The bed
  bedRefused: {
    en: 'The bed did not accept the connection. It only lets a new controller in for about three minutes after a full two-minute power cut, and it accepts one controller at a time. Close any phone app connected to the bed.',
    no: 'Sengen godtok ikke tilkoblingen. Den slipper bare inn en ny kontroller i omtrent tre minutter etter at strømmen har vært helt av i to minutter, og bare én om gangen. Lukk en eventuell mobilapp som er koblet til sengen.',
    da: 'Sengen accepterede ikke forbindelsen. Den lukker kun en ny styring ind i cirka tre minutter, efter at strømmen har været helt afbrudt i to minutter, og kun én ad gangen. Luk en eventuel mobilapp, der er forbundet med sengen.',
    sv: 'Sängen godtog inte anslutningen. Den släpper bara in en ny styrenhet i ungefär tre minuter efter att strömmen varit helt bruten i två minuter, och bara en i taget. Stäng eventuell mobilapp som är ansluten till sängen.',
    de: 'Das Bett hat die Verbindung nicht angenommen. Es lässt eine neue Steuerung nur etwa drei Minuten lang zu, nachdem es zwei Minuten ganz vom Strom getrennt war, und nur eine zur gleichen Zeit. Schließe jede Handy-App, die mit dem Bett verbunden ist.',
    nl: 'Het bed accepteerde de verbinding niet. Het laat een nieuwe bediening alleen toe gedurende ongeveer drie minuten nadat de stroom twee minuten helemaal weg is geweest, en maar één tegelijk. Sluit een telefoonapp die met het bed is verbonden.',
    fr: 'Le lit n\'a pas accepté la connexion. Il n\'accepte un nouveau contrôleur que pendant environ trois minutes après une coupure de courant complète de deux minutes, et un seul à la fois. Fermez toute application mobile connectée au lit.',
    it: 'Il letto non ha accettato la connessione. Accetta un nuovo telecomando solo per circa tre minuti dopo due minuti di completa assenza di corrente, e uno alla volta. Chiudi eventuali app sul telefono collegate al letto.',
    es: 'La cama no aceptó la conexión. Solo admite un mando nuevo durante unos tres minutos después de estar dos minutos totalmente sin corriente, y uno a la vez. Cierra cualquier aplicación del móvil conectada a la cama.',
    pl: 'Łóżko nie przyjęło połączenia. Nowe sterowanie wpuszcza tylko przez około trzy minuty po pełnym odłączeniu zasilania na dwie minuty, i tylko jedno naraz. Zamknij aplikację w telefonie połączoną z łóżkiem.',
    ru: 'Кровать не приняла подключение. Новое управление она допускает лишь около трёх минут после полного отключения питания на две минуты, и только одно за раз. Закройте приложение на телефоне, подключённое к кровати.',
    ko: '침대가 연결을 받아들이지 않았습니다. 전원을 2분 동안 완전히 끈 뒤 약 3분 동안만 새 컨트롤러를 받아들이며, 한 번에 하나만 가능합니다. 침대에 연결된 휴대폰 앱이 있으면 닫으세요.',
    ar: 'لم يقبل السرير الاتصال. لا يسمح بوحدة تحكم جديدة إلا لنحو ثلاث دقائق بعد فصل الكهرباء تمامًا لمدة دقيقتين، ويقبل وحدة واحدة في كل مرة. أغلق أي تطبيق هاتف متصل بالسرير.',
  },
  bedSilent: {
    en: 'The bed did not answer. It is probably too far from the proxy, or asleep.',
    no: 'Sengen svarte ikke. Den er trolig for langt fra proxyen, eller i dvale.',
    da: 'Sengen svarede ikke. Den er sandsynligvis for langt fra proxyen eller i dvale.',
    sv: 'Sängen svarade inte. Den är troligen för långt från proxyn eller i viloläge.',
    de: 'Das Bett hat nicht geantwortet. Es ist wahrscheinlich zu weit vom Proxy entfernt oder im Ruhezustand.',
    nl: 'Het bed antwoordde niet. Het staat waarschijnlijk te ver van de proxy of is in slaapstand.',
    fr: 'Le lit n\'a pas répondu. Il est probablement trop loin du proxy, ou en veille.',
    it: 'Il letto non ha risposto. Probabilmente è troppo lontano dal proxy o in standby.',
    es: 'La cama no respondió. Probablemente esté demasiado lejos del proxy o en reposo.',
    pl: 'Łóżko nie odpowiedziało. Prawdopodobnie jest za daleko od proxy albo jest uśpione.',
    ru: 'Кровать не ответила. Вероятно, она слишком далеко от прокси или в спящем режиме.',
    ko: '침대가 응답하지 않았습니다. 프록시에서 너무 멀거나 절전 상태일 수 있습니다.',
    ar: 'لم يستجب السرير. من المرجح أنه بعيد جدًا عن الوكيل أو في وضع السكون.',
  },
  pairingRefused: {
    en: 'The bed refused Bluetooth pairing.',
    no: 'Sengen avviste Bluetooth-paringen.',
    da: 'Sengen afviste Bluetooth-parringen.',
    sv: 'Sängen avvisade Bluetooth-parkopplingen.',
    de: 'Das Bett hat die Bluetooth-Kopplung abgelehnt.',
    nl: 'Het bed weigerde de bluetooth-koppeling.',
    fr: 'Le lit a refusé l\'appairage Bluetooth.',
    it: 'Il letto ha rifiutato l\'abbinamento Bluetooth.',
    es: 'La cama rechazó el emparejamiento Bluetooth.',
    pl: 'Łóżko odrzuciło parowanie Bluetooth.',
    ru: 'Кровать отклонила сопряжение по Bluetooth.',
    ko: '침대가 블루투스 페어링을 거부했습니다.',
    ar: 'رفض السرير الاقتران عبر البلوتوث.',
  },
  forgetFailed: {
    en: 'The proxy could not forget the bed.',
    no: 'Proxyen klarte ikke å glemme sengen.',
    da: 'Proxyen kunne ikke glemme sengen.',
    sv: 'Proxyn kunde inte glömma sängen.',
    de: 'Der Proxy konnte das Bett nicht vergessen.',
    nl: 'De proxy kon het bed niet vergeten.',
    fr: 'Le proxy n\'a pas pu oublier le lit.',
    it: 'Il proxy non è riuscito a dimenticare il letto.',
    es: 'El proxy no pudo olvidar la cama.',
    pl: 'Proxy nie mogło zapomnieć łóżka.',
    ru: 'Прокси не смог забыть кровать.',
    ko: '프록시가 침대 정보를 지우지 못했습니다.',
    ar: 'لم يتمكن الوكيل من نسيان السرير.',
  },
  bedRejected: {
    en: 'The bed rejected the command.',
    no: 'Sengen avviste kommandoen.',
    da: 'Sengen afviste kommandoen.',
    sv: 'Sängen avvisade kommandot.',
    de: 'Das Bett hat den Befehl abgelehnt.',
    nl: 'Het bed weigerde de opdracht.',
    fr: 'Le lit a rejeté la commande.',
    it: 'Il letto ha rifiutato il comando.',
    es: 'La cama rechazó la orden.',
    pl: 'Łóżko odrzuciło polecenie.',
    ru: 'Кровать отклонила команду.',
    ko: '침대가 명령을 거부했습니다.',
    ar: 'رفض السرير الأمر.',
  },
  notLinak: {
    en: 'This does not look like a LINAK bed: it lacks what the app controls it with.',
    no: 'Dette ser ikke ut som en LINAK-seng: den mangler det appen styrer den med.',
    da: 'Det ligner ikke en LINAK-seng: den mangler det, appen styrer den med.',
    sv: 'Det ser inte ut som en LINAK-säng: den saknar det som appen styr den med.',
    de: 'Das sieht nicht nach einem LINAK-Bett aus: Es fehlt, womit die App es steuert.',
    nl: 'Dit lijkt geen LINAK-bed: het mist waarmee de app het bedient.',
    fr: 'Cela ne ressemble pas à un lit LINAK : il manque ce que l\'application utilise pour le commander.',
    it: 'Non sembra un letto LINAK: manca ciò con cui l\'app lo controlla.',
    es: 'Esto no parece una cama LINAK: le falta lo que la aplicación usa para controlarla.',
    pl: 'To nie wygląda na łóżko LINAK: brakuje tego, czym aplikacja nim steruje.',
    ru: 'Это не похоже на кровать LINAK: нет того, через что приложение ею управляет.',
    ko: 'LINAK 침대가 아닌 것 같습니다. 앱이 제어에 사용하는 기능이 없습니다.',
    ar: 'لا يبدو هذا سرير LINAK: ينقصه ما يستخدمه التطبيق للتحكم به.',
  },

  // --- Flow tags: what moved. The words are those of the cards in app.json.
  legUp: { en: 'legs up', no: 'beinende opp', da: 'fodende op', sv: 'fotända upp', de: 'Fußende hoch', nl: 'voeteneinde omhoog', fr: 'pieds vers le haut', it: 'lato piedi su', es: 'pies arriba', pl: 'nogi w górę', ru: 'ноги вверх', ko: '발쪽 올리기', ar: 'رفع طرف القدمين' },
  legDown: { en: 'legs down', no: 'beinende ned', da: 'fodende ned', sv: 'fotända ner', de: 'Fußende runter', nl: 'voeteneinde omlaag', fr: 'pieds vers le bas', it: 'lato piedi giù', es: 'pies abajo', pl: 'nogi w dół', ru: 'ноги вниз', ko: '발쪽 내리기', ar: 'خفض طرف القدمين' },
  backUp: { en: 'back up', no: 'øvre del opp', da: 'hovedende op', sv: 'huvudända upp', de: 'Kopfende hoch', nl: 'hoofdeinde omhoog', fr: 'tête vers le haut', it: 'lato testa su', es: 'cabecera arriba', pl: 'wezgłowie w górę', ru: 'изголовье вверх', ko: '머리쪽 올리기', ar: 'رفع طرف الرأس' },
  backDown: { en: 'back down', no: 'øvre del ned', da: 'hovedende ned', sv: 'huvudända ner', de: 'Kopfende runter', nl: 'hoofdeinde omlaag', fr: 'tête vers le bas', it: 'lato testa giù', es: 'cabecera abajo', pl: 'wezgłowie w dół', ru: 'изголовье вниз', ko: '머리쪽 내리기', ar: 'خفض طرف الرأس' },
  bothUp: { en: 'both up', no: 'begge opp', da: 'begge op', sv: 'båda upp', de: 'beide hoch', nl: 'beide omhoog', fr: 'les deux vers le haut', it: 'entrambi su', es: 'ambos arriba', pl: 'oba w górę', ru: 'обе секции вверх', ko: '둘 다 올리기', ar: 'رفع الطرفين' },
  bothDown: { en: 'both down', no: 'begge ned', da: 'begge ned', sv: 'båda ner', de: 'beide runter', nl: 'beide omlaag', fr: 'les deux vers le bas', it: 'entrambi giù', es: 'ambos abajo', pl: 'oba w dół', ru: 'обе секции вниз', ko: '둘 다 내리기', ar: 'خفض الطرفين' },
  sitUp: { en: 'sitting up', no: 'sittestilling', da: 'siddestilling', sv: 'sittläge', de: 'Aufsitzen', nl: 'rechtop zitten', fr: 'position assise', it: 'posizione seduta', es: 'posición sentada', pl: 'pozycja siedząca', ru: 'сидячее положение', ko: '앉은 자세', ar: 'وضعية الجلوس' },
  legRelief: { en: 'leg relief', no: 'avlastning', da: 'benaflastning', sv: 'benavlastning', de: 'Beinentlastung', nl: 'benen ontlasten', fr: 'soulagement des jambes', it: 'scarico gambe', es: 'alivio de piernas', pl: 'odciążenie nóg', ru: 'разгрузка ног', ko: '다리 완화', ar: 'إراحة الساقين' },
  lightOn: { en: 'light on', no: 'lys på', da: 'lys tændt', sv: 'belysning på', de: 'Licht an', nl: 'licht aan', fr: 'lumière allumée', it: 'luce accesa', es: 'luz encendida', pl: 'światło włączone', ru: 'подсветка включена', ko: '조명 켜기', ar: 'تشغيل الإضاءة' },
  lightOff: { en: 'light off', no: 'lys av', da: 'lys slukket', sv: 'belysning av', de: 'Licht aus', nl: 'licht uit', fr: 'lumière éteinte', it: 'luce spenta', es: 'luz apagada', pl: 'światło wyłączone', ru: 'подсветка выключена', ko: '조명 끄기', ar: 'إطفاء الإضاءة' },

  // --- Flow tags: why it stopped
  stopped: { en: 'stop was pressed', no: 'det ble trykket på stopp', da: 'der blev trykket på stop', sv: 'stopp trycktes', de: 'Stopp wurde gedrückt', nl: 'stop werd ingedrukt', fr: 'arrêt a été pressé', it: 'è stato premuto stop', es: 'se pulsó parar', pl: 'naciśnięto stop', ru: 'нажали стоп', ko: '정지를 눌렀음', ar: 'تم الضغط على إيقاف' },
  timeout: { en: 'the maximum run time was reached', no: 'lengste kjøretid ble nådd', da: 'den maksimale køretid blev nået', sv: 'den längsta körtiden nåddes', de: 'die maximale Laufzeit wurde erreicht', nl: 'de maximale looptijd werd bereikt', fr: 'la durée maximale a été atteinte', it: 'è stata raggiunta la durata massima', es: 'se alcanzó el tiempo máximo', pl: 'osiągnięto maksymalny czas ruchu', ru: 'достигнуто максимальное время движения', ko: '최대 작동 시간에 도달했음', ar: 'تم بلوغ أقصى مدة تشغيل' },
  removed: { en: 'the bed was removed', no: 'sengen ble fjernet', da: 'sengen blev fjernet', sv: 'sängen togs bort', de: 'das Bett wurde entfernt', nl: 'het bed werd verwijderd', fr: 'le lit a été supprimé', it: 'il letto è stato rimosso', es: 'se eliminó la cama', pl: 'łóżko zostało usunięte', ru: 'кровать была удалена', ko: '침대가 제거되었음', ar: 'تمت إزالة السرير' },
  finished: { en: 'the command finished', no: 'kommandoen ble ferdig', da: 'kommandoen blev færdig', sv: 'kommandot blev klart', de: 'der Befehl wurde beendet', nl: 'de opdracht was klaar', fr: 'la commande est terminée', it: 'il comando è terminato', es: 'la orden terminó', pl: 'polecenie zostało zakończone', ru: 'команда завершена', ko: '명령이 완료되었음', ar: 'انتهى الأمر' },
  failed: { en: 'the command failed', no: 'kommandoen feilet', da: 'kommandoen mislykkedes', sv: 'kommandot misslyckades', de: 'der Befehl ist fehlgeschlagen', nl: 'de opdracht is mislukt', fr: 'la commande a échoué', it: 'il comando non è riuscito', es: 'la orden falló', pl: 'polecenie nie powiodło się', ru: 'команда не выполнена', ko: '명령이 실패했음', ar: 'فشل الأمر' },
  reached: { en: 'the position was reached', no: 'stillingen ble nådd', da: 'stillingen blev nået', sv: 'läget nåddes', de: 'die Position wurde erreicht', nl: 'de stand werd bereikt', fr: 'la position a été atteinte', it: 'la posizione è stata raggiunta', es: 'se alcanzó la posición', pl: 'osiągnięto pozycję', ru: 'положение достигнуто', ko: '위치에 도달했음', ar: 'تم بلوغ الوضعية' },
});

// What the network layer reports on its own when the board is not there.
const UNREACHABLE = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'EHOSTDOWN', 'ENETUNREACH',
  'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE']);

/** The key a language has in the tables. Homey says "nb" for Norwegian in places. */
function languageKey(language) {
  const tag = String(language || 'en').toLowerCase().slice(0, 2);
  const key = tag === 'nb' || tag === 'nn' ? 'no' : tag;
  return LANGUAGES.includes(key) ? key : 'en';
}

/** The text for `key` in the user's language, English when it is missing. */
function say(key, language) {
  const entry = TEXTS[key];
  if (!entry) return '';
  return entry[languageKey(language)] || entry.en;
}

/** An English error that knows its translation. `message` defaults to the English text. */
function problem(key, message = say(key, 'en')) {
  return Object.assign(new Error(message), { messageKey: key });
}

const keyOf = (error) => (error && (error.messageKey || (UNREACHABLE.has(error.code) ? 'proxySilent' : null))) || null;

/** The user's text for a known error, or null. For a page that has its own words for the rest. */
function describe(error, language) {
  return say(keyOf(error), language) || null;
}

/**
 * The error as the user should read it. An English user gets the app's own
 * message as it is, since it can hold more detail, but not the raw words of the
 * network. Without a translation everyone gets the original: English words are
 * better than hiding what happened.
 */
function localize(error, language) {
  const key = keyOf(error);
  if (!key || !TEXTS[key]) return error;
  if (error.messageKey && languageKey(language) === 'en') return error;
  const { code, attError, bleError } = error;
  const translated = Object.assign(new Error(say(key, language)), { messageKey: key, cause: error });
  if (code !== undefined) translated.code = code;
  if (attError !== undefined) translated.attError = attError;
  if (bleError !== undefined) translated.bleError = bleError;
  return translated;
}

module.exports = {
  LANGUAGES, TEXTS, languageKey, say, problem, describe, localize,
};
