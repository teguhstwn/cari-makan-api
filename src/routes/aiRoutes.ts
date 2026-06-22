import { Router } from 'express';
import { searchPlacesByChat } from '../controllers/aiController.js';
import { authenticateToken } from '../middlewares/authMiddleware.js';

const router = Router();

router.post('/search', authenticateToken, searchPlacesByChat);

export default router;
