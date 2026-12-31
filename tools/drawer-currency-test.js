// Run without a display or session bus: gjs -m tools/drawer-currency-test.js
import GLib from 'gi://GLib';
import {CurrencyRates} from '../lib/currencyRates.js';
import {calculate} from '../lib/drawerCalculator.js';
import {currencyAnswer, currencyQuestion, localeRegion, parseRates, regionCurrency} from '../lib/drawerCurrency.js';

let checks = 0;
function equal(actual, expected, label) {
    if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    checks++;
}
const short = (query, region) => {
    const question = currencyQuestion(query, region);
    return question && `${question.amount} ${question.from} ${question.to}`;
};

for (const [query, expected, region] of [
    ['$200 in INR', '200 USD INR'], ['200 usd to inr', '200 USD INR'], ['10 EUR in JPY', '10 EUR JPY'],
    ['100 USD', '100 USD INR', 'IN'], ['100 USD', '100 USD EUR', 'US'], ['100 USD', '100 USD EUR'], ['50 euros', '50 EUR USD', 'DE'],
    ['₹500', '500 INR USD', 'IN'], ['1,234.50 dollars to euros', '1234.5 USD EUR'], ['usd to inr', '1 USD INR'],
    ['euro to dollar', '1 EUR USD'], ['USD 200 to GBP', '200 USD GBP'], ['US$20 in C$', '20 USD CAD'], ['5k eur to usd', '5000 EUR USD'],
    ['2 million yen in dollars', '2000000 JPY USD'], ['how much is 20 pounds in euros?', '20 GBP EUR'],
    ['convert 30 swiss francs to polish złoty', '30 CHF PLN'], ['¥100 to usd', '100 CNY USD', 'CN'], ['¥100 to usd', '100 JPY USD', 'JP'],
    ['3 try to usd', '3 TRY USD'], ['200usd in inr', '200 USD INR'], ['15 canadian dollars', '15 CAD USD', 'US'],
]) {
    equal(calculate(query), null, `the calculator leaves ${query}`);
    equal(short(query, region), expected, `${query} (${region})`);
}
for (const query of ['', '200', 'usd', '5 all', '10 top', 'try to all', '3 try to all', 'time in tokyo', '20 pounds', '2 won', 'what is love',
    '-5 usd to eur', '0 usd to eur', '5 usd to usd', '200 usd to', '200 usd to xyz', '1.2.3 usd', '5 km in mi', 'the euro', '$', '$HOME', 'usd 5 eur',
    'all in', 'windows 11 in all'])
    equal(currencyQuestion(query, 'US'), null, `null for ${JSON.stringify(query)}`);

equal([localeRegion('en_IN.UTF-8'), localeRegion('de_DE@euro'), localeRegion('C'), localeRegion(null)], ['IN', 'DE', null, null], 'regions');
equal([regionCurrency('IN'), regionCurrency('HR'), regionCurrency(null), regionCurrency('')], ['INR', 'EUR', null, null], 'region currencies');

const reply = [
    {date: '2026-12-31', base: 'EUR', quote: 'USD', rate: 1.06}, {date: '2026-12-30', base: 'EUR', quote: 'INR', rate: 99.64},
    {date: '2026-12-31', base: 'EUR', quote: 'JPY', rate: 172.23}, {date: '2026-12-31', base: 'EUR', quote: 'GBP', rate: 0.83},
    {date: '2026-12-31', base: 'EUR', quote: 'BTC', rate: 0.00001}, {date: '2026-12-31', base: 'EUR', quote: 'CAD', rate: -1},
    {date: 'soon', base: 'EUR', quote: 'AUD', rate: 2}, {date: '2026-12-31', base: 'USD', quote: 'CHF', rate: 2}, null,
];
const rates = parseRates(reply);
equal(Object.keys(rates), ['EUR', 'USD', 'INR', 'JPY', 'GBP'], 'only valid rates of known currencies');
equal([parseRates(null), parseRates({}), parseRates([])], [null, null, null], 'bad replies');
const answer = (query, region) => currencyAnswer(currencyQuestion(query, region), rates, date => date);
equal(answer('$200 in INR', 'US'), {kind: 'currency', amount: 200, from: {symbol: 'USD'}, to: {symbol: 'INR'}, value: 200 / 1.06 * 99.64,
    text: '18,800 INR', others: ['188.68 EUR', '156.60 GBP', '32,496 JPY'],
    footer: '1 USD = 94 INR on 2026-12-30, from Frankfurter'}, 'card text');
equal(answer('1 inr to usd').text, '0.0106 USD', 'small amounts keep three digits');
equal(answer('10 eur to usd').footer, '1 EUR = 1.06 USD on 2026-12-31, from Frankfurter', 'the euro has no date of its own');
equal(answer('10 cad to usd'), null, 'a currency without a rate');

// The rates client: one download, a saved copy, and old rates when offline.
const folder = GLib.dir_make_tmp('andromeda-currency-XXXXXX');
const path = `${folder}/rates.json`;
const addresses = [];
let online = true, now = 1000000;
const http = {
    async get(address) {
        addresses.push(address);
        return online ? {data: new TextEncoder().encode(JSON.stringify(reply))} : null;
    },
    destroy() {},
};
try {
    const client = new CurrencyRates({http, path, now: () => now});
    await Promise.all([client.update(), client.update()]);
    equal([client.fresh, addresses], [true, ['https://api.frankfurter.dev/v2/rates']], 'one fixed request');
    const second = new CurrencyRates({http, path, now: () => now});
    await second.update();
    equal([second.rates, addresses.length], [rates, 1], 'saved rates need no download');
    online = false;
    now += 7 * 3600;
    await second.update();
    equal([second.rates, second.fresh, addresses.length], [rates, false, 2], 'old rates stay when offline');
    await second.update();
    equal(addresses.length, 2, 'no retry right away');
    online = true;
    now += 61;
    await second.update();
    equal([second.fresh, addresses.length], [true, 3], 'a later retry works');
    GLib.file_set_contents(path, '{"fetched": 1, "rates": 4');
    const damaged = new CurrencyRates({http, path, now: () => now});
    await damaged.update();
    equal([damaged.fresh, addresses.length], [true, 4], 'a damaged copy is replaced');
    now += 7 * 3600;
    const pending = damaged.update();
    damaged.destroy();
    await pending;
    equal(damaged.fresh, false, 'a canceled update changes nothing');
} finally {
    GLib.unlink(path);
    GLib.rmdir(folder);
}
print(`drawer-currency-test: ${checks} checks passed`);
