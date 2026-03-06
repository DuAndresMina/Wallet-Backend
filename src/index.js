import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import cron from 'node-cron';

// Routes
import authRouter from './routes/auth.js';
import exchangeRatesRouter from './routes/exchange-rates.js';
import incomesRouter from './routes/incomes.js';
import expensesRouter from './routes/expenses.js';
import categoriesRouter from './routes/categories.js';
import budgetsRouter from './routes/budgets.js';
import receiptsRouter from './routes/receipts.js';
import reportsRouter from './routes/reports.js';
import dashboardRouter from './routes/dashboard.js';
import savingsRouter from './routes/savings.js';
// Middleware
import { requireAuth } from './middleware/authMiddleware.js';
// Services
import { fetchAndStoreDailyRate } from './services/exchangeRateService.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(helmet());
// CORS Configuration
const allowedOrigins = [
    process.env.FRONTEND_URL,
    'http://localhost:5173',
    'http://localhost:5174',
    'https://' + process.env.VERCEL_URL // Vercel dynamic env
].filter(Boolean);

app.use(cors({
    origin: (origin, callback) => {
        // Allow requests with no origin (like mobile apps or curl)
        if (!origin) return callback(null, true);
        if (allowedOrigins.indexOf(origin) !== -1 || process.env.NODE_ENV === 'development') {
            callback(null, true);
        } else {
            callback(new Error('Not allowed by CORS'));
        }
    },
    credentials: true
}));
app.use(express.json());
app.use('/uploads', express.static('uploads'));
app.use(express.urlencoded({ extended: true }));

// Health check
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// API Routes
// Auth routes (public - no auth required)
app.use('/api/auth', authRouter);

// Apply auth middleware to all other API routes
app.use('/api', requireAuth);

// Protected routes (require authentication)
app.use('/api/exchange-rates', exchangeRatesRouter);
app.use('/api/incomes', incomesRouter);
app.use('/api/expenses', expensesRouter);
app.use('/api/categories', categoriesRouter);
app.use('/api/budgets', budgetsRouter);
app.use('/api/receipts', receiptsRouter);
app.use('/api/reports', reportsRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/savings', savingsRouter);

// Error handling middleware
app.use((err, req, res, next) => {
    console.error('Error:', err);
    res.status(err.status || 500).json({
        error: err.message || 'Internal server error',
        ...(process.env.NODE_ENV === 'development' && { stack: err.stack })
    });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
});

// Cron job: Fetch exchange rate daily at 8:00 AM
cron.schedule('0 8 * * *', async () => {
    console.log('Fetching daily exchange rate...');
    try {
        await fetchAndStoreDailyRate();
        console.log('Exchange rate updated successfully');
    } catch (error) {
        console.error('Failed to fetch exchange rate:', error);
    }
});

// Start server
app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log(`📊 API available at http://localhost:${PORT}/api`);
});

export default app;
