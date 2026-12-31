import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {writeText} from './appColors.js';
import {io} from './desktopStore.js';
import {parseRates} from './drawerCurrency.js';
import {HttpFetch} from './httpFetch.js';

// Every rate at once, so the request never says what was typed.
const ADDRESS = 'https://api.frankfurter.dev/v2/rates';
const FRESH = 6 * 60 * 60;
const RETRY = 60;

export class CurrencyRates {
    constructor({http = new HttpFetch(), path = `${GLib.get_user_cache_dir()}/andromeda/currency-rates.json`,
        now = () => GLib.get_real_time() / GLib.USEC_PER_SEC} = {}) {
        this._http = http;
        this._file = Gio.File.new_for_path(path);
        this._now = now;
        this._cancellable = null;
        this._update = null;
        this._failed = -Infinity;
        this._fetched = 0;
        this.rates = null;
    }

    get fresh() {
        const age = this._now() - this._fetched;
        return !!this.rates && age >= 0 && age < FRESH;
    }

    // Resolves once the rates are as new as they can be now. Old rates stay when a download fails.
    update() {
        if (this.fresh)
            return Promise.resolve();
        if (!this._update) {
            const cancellable = this._cancellable = new Gio.Cancellable();
            const update = this._update = this._run(cancellable).finally(() => {
                if (this._update === update)
                    this._update = this._cancellable = null;
            });
        }
        return this._update;
    }

    async _run(cancellable) {
        try {
            if (!this.rates)
                await this._load(cancellable);
            const since = this._now() - this._failed;
            if (cancellable.is_cancelled() || this.fresh || since >= 0 && since < RETRY)
                return;
            const reply = await this._http.get(ADDRESS, cancellable, {allow: uri => uri.get_host() === 'api.frankfurter.dev'});
            if (cancellable.is_cancelled())
                return;
            const rates = reply && parseRates(JSON.parse(new TextDecoder().decode(reply.data)));
            if (!rates) {
                this._failed = this._now();
                return;
            }
            this.rates = rates;
            this._fetched = this._now();
            await writeText(this._file, JSON.stringify({fetched: this._fetched, rates}));
        } catch (error) {
            if (!cancellable.is_cancelled()) {
                if (!this.fresh)
                    this._failed = this._now();
                console.warn(`Andromeda exchange rates: ${error.message}`);
            }
        }
    }

    async _load(cancellable) {
        try {
            const [, bytes] = await io(this._file, 'load_contents_async', 'load_contents_finish', cancellable);
            const {fetched, rates} = JSON.parse(new TextDecoder().decode(bytes));
            const checked = parseRates(Object.entries(rates).map(([quote, [rate, date]]) => ({base: 'EUR', quote, rate, date})));
            if (checked && Number.isFinite(fetched) && !cancellable.is_cancelled()) {
                this.rates = checked;
                this._fetched = fetched;
            }
        } catch { /* No saved rates, or a damaged file: download them. */ }
    }

    destroy() {
        this._cancellable?.cancel();
        this._update = this._cancellable = null;
        this._http.destroy();
    }
}
