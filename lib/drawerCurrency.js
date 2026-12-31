import {formatNumber, parseLeadingNumber} from './drawerCalculator.js';

// Code, English name, and the regions (ISO 3166) that use it. Rates for anything else are ignored.
const CURRENCIES = new Map(`
AED|UAE Dirham|AE
AFN|Afghan Afghani|AF
ALL|Albanian Lek|AL
AMD|Armenian Dram|AM
ANG|Netherlands Antillean Guilder|
AOA|Angolan Kwanza|AO
ARS|Argentine Peso|AR
AUD|Australian Dollar|AU KI NR TV
AWG|Aruban Florin|AW
AZN|Azerbaijani Manat|AZ
BAM|Bosnian Convertible Mark|BA
BBD|Barbadian Dollar|BB
BDT|Bangladeshi Taka|BD
BHD|Bahraini Dinar|BH
BIF|Burundian Franc|BI
BMD|Bermudian Dollar|BM
BND|Brunei Dollar|BN
BOB|Bolivian Boliviano|BO
BRL|Brazilian Real|BR
BSD|Bahamian Dollar|BS
BTN|Bhutanese Ngultrum|BT
BWP|Botswana Pula|BW
BYN|Belarusian Ruble|BY
BZD|Belize Dollar|BZ
CAD|Canadian Dollar|CA
CDF|Congolese Franc|CD
CHF|Swiss Franc|CH LI
CLP|Chilean Peso|CL
CNY|Chinese Yuan|CN
COP|Colombian Peso|CO
CRC|Costa Rican Colon|CR
CUP|Cuban Peso|CU
CVE|Cape Verdean Escudo|CV
CZK|Czech Koruna|CZ
DJF|Djiboutian Franc|DJ
DKK|Danish Krone|DK FO GL
DOP|Dominican Peso|DO
DZD|Algerian Dinar|DZ
EGP|Egyptian Pound|EG
ERN|Eritrean Nakfa|ER
ETB|Ethiopian Birr|ET
EUR|Euro|AD AT AX BE BG BL CY DE EE ES FI FR GF GP GR HR IE IT LT LU LV MC ME MF MQ MT NL PM PT RE SI SK SM VA XK YT
FJD|Fijian Dollar|FJ
FKP|Falkland Pound|FK
GBP|British Pound|GB GG IM JE
GEL|Georgian Lari|GE
GHS|Ghanaian Cedi|GH
GIP|Gibraltar Pound|GI
GMD|Gambian Dalasi|GM
GNF|Guinean Franc|GN
GTQ|Guatemalan Quetzal|GT
GYD|Guyanese Dollar|GY
HKD|Hong Kong Dollar|HK
HNL|Honduran Lempira|HN
HTG|Haitian Gourde|HT
HUF|Hungarian Forint|HU
IDR|Indonesian Rupiah|ID
ILS|Israeli Shekel|IL PS
INR|Indian Rupee|IN
IQD|Iraqi Dinar|IQ
IRR|Iranian Rial|IR
ISK|Icelandic Krona|IS
JMD|Jamaican Dollar|JM
JOD|Jordanian Dinar|JO
JPY|Japanese Yen|JP
KES|Kenyan Shilling|KE
KGS|Kyrgyzstani Som|KG
KHR|Cambodian Riel|KH
KMF|Comorian Franc|KM
KRW|South Korean Won|KR
KWD|Kuwaiti Dinar|KW
KYD|Cayman Islands Dollar|KY
KZT|Kazakhstani Tenge|KZ
LAK|Lao Kip|LA
LBP|Lebanese Pound|LB
LKR|Sri Lankan Rupee|LK
LRD|Liberian Dollar|LR
LSL|Lesotho Loti|LS
LYD|Libyan Dinar|LY
MAD|Moroccan Dirham|EH MA
MDL|Moldovan Leu|MD
MGA|Malagasy Ariary|MG
MKD|Macedonian Denar|MK
MMK|Myanmar Kyat|MM
MNT|Mongolian Tugrik|MN
MOP|Macanese Pataca|MO
MRU|Mauritanian Ouguiya|MR
MUR|Mauritian Rupee|MU
MVR|Maldivian Rufiyaa|MV
MWK|Malawian Kwacha|MW
MXN|Mexican Peso|MX
MYR|Malaysian Ringgit|MY
MZN|Mozambican Metical|MZ
NAD|Namibian Dollar|NA
NGN|Nigerian Naira|NG
NIO|Nicaraguan Cordoba|NI
NOK|Norwegian Krone|NO SJ
NPR|Nepalese Rupee|NP
NZD|New Zealand Dollar|CK NU NZ TK
OMR|Omani Rial|OM
PAB|Panamanian Balboa|PA
PEN|Peruvian Sol|PE
PGK|Papua New Guinean Kina|PG
PHP|Philippine Peso|PH
PKR|Pakistani Rupee|PK
PLN|Polish Zloty|PL
PYG|Paraguayan Guarani|PY
QAR|Qatari Riyal|QA
RON|Romanian Leu|RO
RSD|Serbian Dinar|RS
RUB|Russian Ruble|RU
RWF|Rwandan Franc|RW
SAR|Saudi Riyal|SA
SBD|Solomon Islands Dollar|SB
SCR|Seychellois Rupee|SC
SDG|Sudanese Pound|SD
SEK|Swedish Krona|SE
SGD|Singapore Dollar|SG
SHP|Saint Helena Pound|SH
SLE|Sierra Leonean Leone|SL
SOS|Somali Shilling|SO
SRD|Surinamese Dollar|SR
SSP|South Sudanese Pound|SS
STN|Sao Tome and Principe Dobra|ST
SYP|Syrian Pound|SY
SZL|Swazi Lilangeni|SZ
THB|Thai Baht|TH
TJS|Tajikistani Somoni|TJ
TMT|Turkmenistani Manat|TM
TND|Tunisian Dinar|TN
TOP|Tongan Paanga|TO
TRY|Turkish Lira|TR
TTD|Trinidad and Tobago Dollar|TT
TWD|Taiwan Dollar|TW
TZS|Tanzanian Shilling|TZ
UAH|Ukrainian Hryvnia|UA
UGX|Ugandan Shilling|UG
USD|US Dollar|AS EC FM GU MH MP PR PW SV TC TL US VG VI
UYU|Uruguayan Peso|UY
UZS|Uzbekistani Som|UZ
VES|Venezuelan Bolivar|VE
VND|Vietnamese Dong|VN
VUV|Vanuatu Vatu|VU
WST|Samoan Tala|WS
XAF|Central African CFA Franc|CF CG CM GA GQ TD
XCD|East Caribbean Dollar|AG AI DM GD KN LC MS VC
XCG|Caribbean Guilder|CW SX
XOF|West African CFA Franc|BF BJ CI GW ML NE SN TG
XPF|CFP Franc|NC PF WF
YER|Yemeni Rial|YE
ZAR|South African Rand|ZA
ZMW|Zambian Kwacha|ZM
`.trim().split('\n').map(line => {
    const [code, name, regions] = line.split('|');
    return [code, {name, regions: regions.split(' ')}];
}));

// Lowercase codes people type. Others, such as "all", "try" and "top", are also everyday words, so
// they only count beside a clear currency.
const COMMON = new Set(('aed ars aud bdt brl cad chf clp cny cop czk dkk egp eur gbp hkd huf idr ils inr jpy kes krw kwd ' +
    'lkr mxn myr ngn nok npr nzd php pkr pln qar ron rub sar sek sgd thb twd uah usd vnd zar').split(' '));

const SYMBOLS = new Map(Object.entries({
    'US$': 'USD', 'A$': 'AUD', 'AU$': 'AUD', 'C$': 'CAD', 'CA$': 'CAD', 'HK$': 'HKD', 'MX$': 'MXN', 'NT$': 'TWD', 'NZ$': 'NZD',
    'R$': 'BRL', 'S$': 'SGD', '$': 'USD', '€': 'EUR', '£': 'GBP', '₹': 'INR', '¥': 'JPY', '￥': 'JPY', '₩': 'KRW', '₽': 'RUB',
    '₺': 'TRY', '₫': 'VND', '฿': 'THB', '₱': 'PHP', '₦': 'NGN', '₪': 'ILS', '₴': 'UAH', '₸': 'KZT', '৳': 'BDT', '₵': 'GHS',
    '₡': 'CRC', '₲': 'PYG', '₾': 'GEL', '₼': 'AZN', '₭': 'LAK', '₮': 'MNT', '៛': 'KHR', '֏': 'AMD',
}));

const WORDS = new Map(Object.entries({
    'dollar': 'USD', 'buck': 'USD', 'american dollar': 'USD', 'united states dollar': 'USD', 'euro': 'EUR', 'pound sterling': 'GBP',
    'sterling': 'GBP', 'rupee': 'INR', 'yen': 'JPY', 'yuan': 'CNY', 'renminbi': 'CNY', 'rmb': 'CNY', 'peso': 'MXN',
    'baht': 'THB', 'ringgit': 'MYR', 'rupiah': 'IDR', 'dong': 'VND', 'zloty': 'PLN', 'forint': 'HUF', 'shekel': 'ILS',
    'new shekel': 'ILS', 'dirham': 'AED', 'taka': 'BDT', 'naira': 'NGN', 'cedi': 'GHS', 'hryvnia': 'UAH', 'ruble': 'RUB',
    'rouble': 'RUB', 'lira': 'TRY', 'tenge': 'KZT', 'riyal': 'SAR', 'korean won': 'KRW', 'new taiwan dollar': 'TWD',
    'emirati dirham': 'AED', 'koruna': 'CZK', 'krona': 'SEK', 'krone': 'NOK', 'swiss franc': 'CHF',
}));
for (const [code, {name}] of CURRENCIES)
    WORDS.set(name.toLowerCase(), code);

// Everyday words, or a weight: a currency only beside a clear one.
const UNSURE_WORDS = new Map(Object.entries({'pound': 'GBP', 'quid': 'GBP', 'real': 'BRL', 'reais': 'BRL', 'won': 'KRW',
    'rand': 'ZAR', 'franc': 'CHF', 'sol': 'PEN'}));

const NO_CENTS = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'IDR', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const OTHERS = ['USD', 'EUR', 'GBP', 'JPY', 'CNY'];
const SCALES = {k: 1e3, thousand: 1e3, million: 1e6, billion: 1e9};
const CUE = /^(?:what is|what['’]s|whats|what are|how much is|how much are|convert|calculate)\s+/i;
const SYMBOL_PREFIX = new RegExp(`^(${[...SYMBOLS.keys()].sort((a, b) => b.length - a.length)
    .map(symbol => symbol.replace(/\$/g, '\\$')).join('|')})\\s*(?=[\\d.])`, 'i');

export function regionCurrency(region) {
    for (const [code, {regions}] of CURRENCIES) {
        if (region && regions.includes(region))
            return code;
    }
    return null;
}

// "en_IN.UTF-8" → "IN".
export function localeRegion(locale) {
    return /^[a-z]{2,3}_([A-Z]{2})(?:[.@]|$)/.exec(locale ?? '')?.[1] ?? null;
}

function lookup(text, local) {
    const symbol = SYMBOLS.get(text.toUpperCase());
    if (symbol)
        return {code: symbol === 'JPY' && local === 'CNY' ? 'CNY' : symbol, sure: true};
    if (CURRENCIES.has(text))
        return {code: text, sure: true};
    const lower = text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '').replaceAll('ł', 'l').replaceAll('đ', 'd');
    if (CURRENCIES.has(lower.toUpperCase()))
        return {code: lower.toUpperCase(), sure: COMMON.has(lower)};
    for (const word of [lower, lower.replace(/s$/, '')]) {
        if (WORDS.has(word))
            return {code: WORDS.get(word), sure: true};
        if (UNSURE_WORDS.has(word))
            return {code: UNSURE_WORDS.get(word), sure: false};
    }
    return null;
}

// "$200", "USD 200", "200 usd", "5k eur" or just "usd".
function parseMoney(text, local) {
    const prefix = SYMBOL_PREFIX.exec(text) ?? /^([a-z]{3})\s*(?=[\d.])/i.exec(text);
    const numeral = prefix ? text.slice(prefix[0].length) : text;
    if (!/^[\d.]/.test(numeral)) {
        const currency = lookup(text, local);
        return currency && {...currency, amount: null};
    }
    const number = parseLeadingNumber(numeral);
    if (!number)
        return null;
    let {value, rest} = number;
    const scale = /^\s*(k|thousand|million|billion)(?![a-z])/i.exec(rest);
    if (scale) {
        value *= SCALES[scale[1].toLowerCase()];
        rest = rest.slice(scale[0].length);
    }
    rest = rest.trim();
    if (prefix && rest || !Number.isFinite(value) || value <= 0)
        return null;
    const currency = lookup(prefix ? prefix[1] : rest, local);
    return currency && {...currency, amount: value};
}

export function currencyQuestion(query, region = null) {
    const text = query.trim().replace(/\s+/g, ' ').replace(/\s*[?!.,=]+$/, '').replace(CUE, '');
    if (!text || text.length > 100)
        return null;
    const local = regionCurrency(region);
    const parts = /^(.+?)\s+(?:in|to|into|as)\s+(.+)$/i.exec(text);
    const from = parseMoney(parts ? parts[1] : text, local);
    if (!from)
        return null;
    let to;
    if (parts) {
        const target = lookup(parts[2], local);
        // "try to all" is a sentence; "3 try to usd" is money.
        if (!target || !(from.sure || target.sure) || from.amount === null && !(from.sure && target.sure))
            return null;
        to = target.code;
    } else {
        if (from.amount === null || !from.sure)
            return null;
        to = [local, 'USD', 'EUR'].find(code => code && code !== from.code);
    }
    if (to === from.code)
        return null;
    const others = [...new Set([local, ...OTHERS])].filter(code => code && code !== from.code && code !== to).slice(0, 3);
    return {amount: from.amount ?? 1, from: from.code, to, others};
}

function formatMoney(value, code) {
    if (value < 1)
        return `${formatNumber(Number(value.toPrecision(3)))} ${code}`;
    if (value >= 1e15)
        return `${formatNumber(value)} ${code}`;
    const [whole, cents] = value.toFixed(NO_CENTS.has(code) ? 0 : 2).split('.');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${grouped}${cents && cents !== '00' ? `.${cents}` : ''} ${code}`;
}

// Frankfurter's reply, kept as {code: [units per euro, date]}.
export function parseRates(reply) {
    if (!Array.isArray(reply))
        return null;
    const rates = {EUR: [1, '9999-12-31']};
    for (const row of reply) {
        if (row?.base === 'EUR' && row.quote !== 'EUR' && CURRENCIES.has(row.quote) && typeof row.rate === 'number' &&
            Number.isFinite(row.rate) && row.rate > 0 && /^\d{4}-\d{2}-\d{2}$/.test(row.date))
            rates[row.quote] = [row.rate, row.date];
    }
    return rates.USD ? rates : null;
}

// formatDate turns "2026-12-30" into the date shown.
export function currencyAnswer({amount, from, to, others}, rates, formatDate) {
    const convert = code => amount / rates[from][0] * rates[code][0];
    if (!rates[from] || !rates[to] || !Number.isFinite(convert(to)))
        return null;
    const date = [rates[from][1], rates[to][1]].sort()[0];
    const rate = rates[to][0] / rates[from][0];
    return {
        kind: 'currency', amount, from: {symbol: from}, to: {symbol: to}, value: convert(to),
        text: formatMoney(convert(to), to),
        others: others.filter(code => rates[code]).map(code => formatMoney(convert(code), code)),
        footer: `1 ${from} = ${formatNumber(Number(rate.toPrecision(5)))} ${to} on ${formatDate(date)}, from Frankfurter`,
    };
}
