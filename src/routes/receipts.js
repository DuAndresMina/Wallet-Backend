import { Router } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import prisma from '../lib/prisma.js';
import { processReceiptOCR } from '../services/ocrService.js';

const router = Router();

// Ensure upload directory exists
const UPLOAD_DIR = 'uploads/receipts';
if (!fs.existsSync(UPLOAD_DIR)) {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Configure multer for disk storage
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_DIR);
    },
    filename: (req, file, cb) => {
        const timestamp = Date.now();
        const ext = path.extname(file.originalname);
        cb(null, `${req.user.id}_${timestamp}${ext}`);
    }
});

const upload = multer({
    storage: storage,
    limits: {
        fileSize: 10 * 1024 * 1024 // 10MB limit
    },
    fileFilter: (req, file, cb) => {
        const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
        if (allowedTypes.includes(file.mimetype)) {
            cb(null, true);
        } else {
            cb(new Error('Invalid file type. Only JPEG, PNG, WebP, and PDF are allowed.'));
        }
    }
});

// GET /api/receipts - List all receipts
router.get('/', async (req, res, next) => {
    try {
        const { expense_id } = req.query;

        const data = await prisma.receipt.findMany({
            where: {
                user_id: req.user.id,
                ...(expense_id ? { expense_id } : {})
            },
            include: {
                expense: {
                    select: {
                        id: true,
                        amount: true,
                        expense_date: true,
                        category: { select: { name: true } }
                    }
                }
            },
            orderBy: { created_at: 'desc' }
        });

        // Add full URL for the frontend
        const baseUrl = `${req.protocol}://${req.get('host')}`;
        const receiptsWithUrls = data.map(receipt => ({
            ...receipt,
            url: `${baseUrl}/${receipt.file_path}`
        }));

        res.json(receiptsWithUrls);
    } catch (error) {
        next(error);
    }
});

// GET /api/receipts/:id - Get single receipt
router.get('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const data = await prisma.receipt.findFirst({
            where: {
                id,
                user_id: req.user.id
            },
            include: {
                expense: {
                    select: {
                        id: true,
                        amount: true,
                        expense_date: true,
                        category: { select: { name: true } }
                    }
                }
            }
        });

        if (!data) {
            return res.status(404).json({ error: 'Receipt not found' });
        }

        const baseUrl = `${req.protocol}://${req.get('host')}`;
        res.json({
            ...data,
            url: `${baseUrl}/${data.file_path}`
        });
    } catch (error) {
        next(error);
    }
});

// POST /api/receipts/upload - Upload receipt and process OCR
router.post('/upload', upload.single('file'), async (req, res, next) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        const file = req.file;
        const filePath = file.path.replace(/\\/g, '/'); // Use forward slashes for URLs

        // Process OCR (only for images)
        let ocrData = null;
        if (file.mimetype.startsWith('image/')) {
            try {
                // Read from disk for OCR
                const buffer = fs.readFileSync(file.path);
                ocrData = await processReceiptOCR(buffer);
            } catch (ocrError) {
                console.warn('OCR processing failed:', ocrError.message);
            }
        }

        // Return upload result with OCR data for user confirmation
        res.json({
            file_path: filePath,
            file_type: file.mimetype,
            ocr_data: ocrData,
            message: 'Receipt uploaded locally. Please confirm the extracted data.'
        });
    } catch (error) {
        next(error);
    }
});

// POST /api/receipts - Create receipt record (after user confirms)
router.post('/', async (req, res, next) => {
    try {
        const { expense_id, file_path, file_type, ocr_data } = req.body;

        if (!file_path) {
            return res.status(400).json({ error: 'File path is required' });
        }

        const data = await prisma.receipt.create({
            data: {
                expense_id: expense_id || null,
                file_path,
                file_type,
                ocr_data: ocr_data || null,
                user_id: req.user.id
            }
        });

        res.status(201).json(data);
    } catch (error) {
        next(error);
    }
});

// PUT /api/receipts/:id - Update receipt (link to expense)
router.put('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;
        const { expense_id } = req.body;

        const updateResult = await prisma.receipt.updateMany({
            where: {
                id,
                user_id: req.user.id
            },
            data: { expense_id }
        });

        if (updateResult.count === 0) {
            return res.status(404).json({ error: 'Receipt not found' });
        }

        const updated = await prisma.receipt.findUnique({
            where: { id }
        });

        res.json(updated);
    } catch (error) {
        next(error);
    }
});

// DELETE /api/receipts/:id - Delete receipt
router.delete('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        // Get receipt to find file path and ensure ownership
        const receipt = await prisma.receipt.findFirst({
            where: { id, user_id: req.user.id }
        });

        if (!receipt) {
            return res.status(404).json({ error: 'Receipt not found' });
        }

        // Delete from local filesystem
        if (fs.existsSync(receipt.file_path)) {
            fs.unlinkSync(receipt.file_path);
        }

        // Delete record
        await prisma.receipt.delete({
            where: { id }
        });

        res.status(204).send();
    } catch (error) {
        next(error);
    }
});

export default router;

