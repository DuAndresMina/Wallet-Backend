import prisma from '../lib/prisma.js';

const DOLAR_API_URL = process.env.DOLAR_API_URL || 'https://api.exchangerate-api.com/v4/latest/USD';

/**
 * Fetch exchange rate from api.exchangerate-api.com
 * Note: This API returns rates relative to USD
 */
export async function fetchExchangeRate() {
    try {
        const response = await fetch(DOLAR_API_URL);
        if (!response.ok) {
            throw new Error(`API responded with status ${response.status}`);
        }
        const data = await response.json();

        // api.exchangerate-api.com returns { base: "USD", rates: { "COP": 4050.50, ... }, date: "2024-02-09" }
        const usdToCop = data.rates.COP;

        if (!usdToCop) {
            throw new Error('COP rate not found in API response');
        }

        return {
            cop_to_usd: 1 / usdToCop,  // How many USD per 1 COP
            usd_to_cop: usdToCop,      // How many COP per 1 USD
            source: 'api.exchangerate-api.com',
            updated_at: new Date().toISOString() // API returns date, but we use current time for record
        };
    } catch (error) {
        console.error('Error fetching exchange rate:', error);
        throw error;
    }
}

/**
 * Check if we already have today's rate
 */
export async function getTodayRate() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const data = await prisma.exchangeRate.findUnique({
        where: { rate_date: today }
    });

    return data;
}

/**
 * Fetch and store daily exchange rate
 * Only calls API if we don't have today's rate yet
 */
export async function fetchAndStoreDailyRate() {
    // Check if we already have today's rate
    const existingRate = await getTodayRate();
    if (existingRate) {
        console.log('Exchange rate for today already exists');
        return existingRate;
    }

    // Fetch new rate
    const rate = await fetchExchangeRate();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    // Store in database
    const data = await prisma.exchangeRate.upsert({
        where: { rate_date: today },
        update: {
            cop_to_usd: rate.cop_to_usd,
            usd_to_cop: rate.usd_to_cop
        },
        create: {
            rate_date: today,
            cop_to_usd: rate.cop_to_usd,
            usd_to_cop: rate.usd_to_cop
        }
    });

    return data;
}

/**
 * Get the latest exchange rate (most recent in DB)
 */
export async function getLatestRate() {
    const data = await prisma.exchangeRate.findFirst({
        orderBy: { rate_date: 'desc' }
    });

    // If no rate exists in DB (e.g. fresh install), try to fetch it
    if (!data) {
        console.log('No exchange rate found in DB. Fetching from API...');
        try {
            return await fetchAndStoreDailyRate();
        } catch (err) {
            console.error('Failed to auto-fetch initial exchange rate:', err);
            return null;
        }
    }

    return data;
}

/**
 * Get exchange rate for a specific date
 */
export async function getRateByDate(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);

    const data = await prisma.exchangeRate.findUnique({
        where: { rate_date: d }
    });

    // If no rate for that date, get the closest previous date
    if (!data) {
        const closestData = await prisma.exchangeRate.findFirst({
            where: {
                rate_date: {
                    lt: d
                }
            },
            orderBy: {
                rate_date: 'desc'
            }
        });

        return closestData;
    }

    return data;
}

/**
 * Convert amount between currencies
 */
export function convertCurrency(amount, fromCurrency, toCurrency, rate) {
    if (fromCurrency === toCurrency) return amount;

    const cop_to_usd = Number(rate.cop_to_usd);
    const usd_to_cop = Number(rate.usd_to_cop);

    if (fromCurrency === 'COP' && toCurrency === 'USD') {
        return amount * cop_to_usd;
    } else if (fromCurrency === 'USD' && toCurrency === 'COP') {
        return amount * usd_to_cop;
    }

    throw new Error(`Unsupported currency conversion: ${fromCurrency} to ${toCurrency}`);
}

