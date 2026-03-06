import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import prisma from '../lib/prisma.js';

const router = Router();

// GET /api/categories - List all categories (Global + User specific)
router.get('/', async (req, res, next) => {
    try {
        const data = await prisma.category.findMany({
            where: {
                OR: [
                    { user_id: null },
                    { user_id: req.user.id }
                ]
            },
            orderBy: {
                name: 'asc'
            }
        });

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// GET /api/categories/:id - Get single category
router.get('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        const data = await prisma.category.findFirst({
            where: {
                id,
                OR: [
                    { user_id: null },
                    { user_id: req.user.id }
                ]
            }
        });

        if (!data) {
            return res.status(404).json({ error: 'Category not found' });
        }

        res.json(data);
    } catch (error) {
        next(error);
    }
});

// POST /api/categories - Create new category (User specific)
router.post('/', [
    body('name').notEmpty().withMessage('Name is required'),
    body('icon').optional(),
    body('color').optional()
], async (req, res, next) => {
    try {
        const errors = validationResult(req);
        if (!errors.isEmpty()) {
            return res.status(400).json({ errors: errors.array() });
        }

        const { name, icon, color } = req.body;

        const data = await prisma.category.create({
            data: {
                name,
                icon,
                color,
                user_id: req.user.id
            }
        });

        res.status(201).json(data);
    } catch (error) {
        if (error.code === 'P2002') { // Prisma unique constraint violation
            return res.status(400).json({ error: 'Category already exists' });
        }
        next(error);
    }
});

// PUT /api/categories/:id - Update category
router.put('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;
        const { name, icon, color } = req.body;

        // Ensure users can only update their own categories
        const updateResult = await prisma.category.updateMany({
            where: {
                id,
                user_id: req.user.id
            },
            data: { name, icon, color }
        });

        if (updateResult.count === 0) {
            return res.status(404).json({ error: 'Category not found or you do not have permission to edit it' });
        }

        const updated = await prisma.category.findUnique({
            where: { id }
        });

        res.json(updated);
    } catch (error) {
        next(error);
    }
});

// DELETE /api/categories/:id - Delete category
router.delete('/:id', async (req, res, next) => {
    try {
        const { id } = req.params;

        // Check if category has expenses
        const expenseCount = await prisma.expense.count({
            where: { category_id: id }
        });

        if (expenseCount > 0) {
            return res.status(400).json({
                error: 'Cannot delete category with associated expenses'
            });
        }

        // Ensure users can only delete their own categories
        const deleteResult = await prisma.category.deleteMany({
            where: {
                id,
                user_id: req.user.id
            }
        });

        if (deleteResult.count === 0) {
            // It might be a global category or someone else's, either way we couldn't delete it.
            return res.status(403).json({ error: 'You do not have permission to delete this category' });
        }

        res.status(204).send();
    } catch (error) {
        next(error);
    }
});


export default router;
