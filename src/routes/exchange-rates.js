import { Router } from 'express';
import { fetchAndStoreDailyRate, getLatestRate, getRateByDate } from '../services/exchangeRateService.js';
import prisma from '../lib/prisma.js';

const router = Router();

// GET /api/exchange-rates/current - Get current (latest) exchange rate
router.get('/current', async (req, res, next) => {
    try {
        // Try to get or fetch today's rate
        let rate;
        try {
            rate = await fetchAndStoreDailyRate();
        } catch (fetchError) {
            // If API fails, get the most recent rate from DB
            console.warn('Could not fetch new rate, using latest from DB:', fetchError.message);
            rate = await getLatestRate();
        }

        if (!rate) {
            return res.status(404).json({ error: 'No exchange rate available' });
        }

        res.json(rate);
    } catch (error) {
        next(error);
    }
});

// GET /api/exchange-rates/latest - Get the latest rate from DB (no API call)
router.get('/latest', async (req, res, next) => {
    try {
        const rate = await getLatestRate();

        if (!rate) {
            return res.status(404).json({ error: 'No exchange rate available' });
        }

        res.json(rate);
    } catch (error) {
        next(error);
    }
});

// GET /api/exchange-rates/:date - Get rate for a specific date
router.get('/:date', async (req, res, next) => {
    try {
        const { date } = req.params;

        // Validate date format
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
            return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD' });
        }

        const rate = await getRateByDate(date);

        if (!rate) {
            return res.status(404).json({ error: 'No exchange rate available for this date' });
        }

        res.json(rate);
    } catch (error) {
        next(error);
    }
});

// GET /api/exchange-rates - Get exchange rate history
router.get('/', async (req, res, next) => {
    try {
        const { from, to, limit = 30 } = req.query;

        const where = {};
        if (from) {
            where.rate_date = { gte: new Date(from) };
        }
        if (to) {
            where.rate_date = { ...where.rate_date, lte: new Date(to) };
        }

        const data = await prisma.exchangeRate.findMany({
            where,
            orderBy: {
                rate_date: 'desc'
            },
            take: parseInt(limit)
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// POST /api/exchange-rates/refresh - Force refresh exchange rate
router.post('/refresh', async (req, res, next) => {
    try {
        const rate = await fetchAndStoreDailyRate();
        res.json(rate);
    } catch (error) {
        next(error);
    }
});

export default router;

