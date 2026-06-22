import { Router } from 'express';
import { addFavorite, getFavorites, deleteFavorite } from '../controllers/favoriteController.js';
import { authenticateToken } from '../middlewares/authMiddleware.js';

const router = Router();

router.post('/', authenticateToken, addFavorite);
router.get('/', authenticateToken, getFavorites);
router.delete('/:id', authenticateToken, deleteFavorite);

export default router;
