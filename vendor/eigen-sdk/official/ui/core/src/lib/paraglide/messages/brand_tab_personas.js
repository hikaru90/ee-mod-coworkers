/* eslint-disable */
import { getLocale, experimentalStaticLocale } from '../runtime.js';

/** @typedef {import('../runtime.js').LocalizedString} LocalizedString */

/** @typedef {{}} Brand_Tab_PersonasInputs */

const en_brand_tab_personas = /** @type {(inputs: Brand_Tab_PersonasInputs) => LocalizedString} */ () => {
	return /** @type {LocalizedString} */ (`Personas`)
};

const de_brand_tab_personas = /** @type {(inputs: Brand_Tab_PersonasInputs) => LocalizedString} */ () => {
	return /** @type {LocalizedString} */ (`Personas`)
};

/**
* | output |
* | --- |
* | "Personas" |
*
* @param {Brand_Tab_PersonasInputs} inputs
* @param {{ locale?: "en" | "de" }} options
* @returns {LocalizedString}
*/
export const brand_tab_personas = /** @type {((inputs?: Brand_Tab_PersonasInputs, options?: { locale?: "en" | "de" }) => LocalizedString) & import('../runtime.js').MessageMetadata<Brand_Tab_PersonasInputs, { locale?: "en" | "de" }, {}>} */ ((inputs = {}, options = {}) => {
	const locale = experimentalStaticLocale ?? options.locale ?? getLocale()
	if (locale === "de") return de_brand_tab_personas(inputs)
	return en_brand_tab_personas(inputs)
});