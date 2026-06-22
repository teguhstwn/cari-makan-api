import type { Request, Response } from 'express';
import axios from 'axios';
import { extractSearchParameters } from '../services/geminiService.js';
import { errorResponse } from '../utils/response.js';

const mapPriceLevel = (level: number): string => {
  switch (level) {
    case 1:
      return 'PRICE_LEVEL_INEXPENSIVE';
    case 2:
      return 'PRICE_LEVEL_MODERATE';
    case 3:
      return 'PRICE_LEVEL_EXPENSIVE';
    case 4:
      return 'PRICE_LEVEL_VERY_EXPENSIVE';
    default:
      return 'PRICE_LEVEL_MODERATE';
  }
};

export const searchPlacesByChat = async (req: Request, res: Response) => {
  try {
    const { user_prompt, lat, lng } = req.body;

    if (!user_prompt || typeof user_prompt !== 'string') {
      return errorResponse(res, 'Prompt pencarian (user_prompt) wajib diisi', 400);
    }

    // 1. Ekstrak parameter pencarian menggunakan Gemini AI
    const aiParams = await extractSearchParameters(user_prompt);

    // 2. Hubungi Google Places API dengan parameter hasil ekstraksi
    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return errorResponse(res, 'Google API Key belum terkonfigurasi di server', 500);
    }

    const requestBody: any = {
      textQuery: aiParams.search_keyword,
      maxResultCount: 20,
    };

    // Terapkan filter priceLevels jika ada
    if (aiParams.price_level) {
      requestBody.priceLevels = [mapPriceLevel(aiParams.price_level)];
    }

    // Terapkan filter openNow jika disiratkan oleh user
    if (aiParams.is_open_now !== undefined) {
      requestBody.openNow = aiParams.is_open_now;
    }

    // Terapkan locationBias jika koordinat user dikirimkan
    if (lat !== undefined && lng !== undefined) {
      requestBody.locationBias = {
        circle: {
          center: {
            latitude: parseFloat(lat as string),
            longitude: parseFloat(lng as string),
          },
          radius: 1500,
        },
      };
    }

    const googleUrl = 'https://places.googleapis.com/v1/places:searchText';
    const response = await axios.post(
      googleUrl,
      requestBody,
      {
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.primaryType,places.location,places.rating',
        },
      }
    );

    const rawPlaces = response.data.places || [];

    // Mapped places sesuai dengan format response mobile yang disepakati
    const places = rawPlaces.map((item: any) => ({
      place_id: item.id,
      name: item.displayName?.text || '',
      rating: item.rating || null,
      address: item.formattedAddress || '',
    }));

    // Response khusus sesuai dengan kesepakatan dengan mobile developer
    return res.status(200).json({
      success: true,
      ai_message: aiParams.friendly_reply,
      search_params_used: {
        search_keyword: aiParams.search_keyword,
        price_level: aiParams.price_level,
        is_open_now: aiParams.is_open_now,
        friendly_reply: aiParams.friendly_reply,
      },
      places,
    });
  } catch (error: any) {
    return errorResponse(res, 'Gagal memproses pencarian berbasis AI', 500, error);
  }
};
