import type { Request, Response } from 'express';
import axios from 'axios';
import { successResponse, errorResponse } from '../utils/response.js';
import redisClient from '../config/redis.js';
import { roundCoordinate } from '../utils/geoUtils.js';

// In-memory map untuk promise deduping (mencegah cache stampede)
const promiseMap = new Map<string, Promise<any>>();

export const getNearbyPlaces = async (req: Request, res: Response) => {
  try {
    const { lat, lng, radius, name, keyword, type } = req.query;

    if (!lat || !lng) {
      return errorResponse(res, 'Latitude (lat) and Longitude (lng) are required', 400);
    }

    // Bulatkan koordinat ke 3 desimal (~111m) untuk keakuratan cache key
    const latRounded = roundCoordinate(Number(lat));
    const lngRounded = roundCoordinate(Number(lng));
    
    // Gunakan parameter lain (radius, type, keyword) ke dalam cacheKey agar pencarian unik
    const cacheKey = `places:${latRounded}:${lngRounded}:${radius || 1500}:${type || 'restaurant'}:${keyword || name || ''}`;

    // 1. Coba ambil data dari Redis Cache
    try {
      const cachedData = await redisClient.get(cacheKey);
      if (cachedData) {
        return successResponse(res, 'Data berhasil diambil (cache)', JSON.parse(cachedData));
      }
    } catch (cacheErr) {
      // Graceful degradation: Log error jika Redis down, tapi lanjutkan proses fetch original
      console.error('Redis GET Error:', cacheErr);
    }

    // 2. Cek Promise Deduping Map untuk mencegah Cache Stampede
    if (promiseMap.has(cacheKey)) {
      try {
        const data = await promiseMap.get(cacheKey);
        return successResponse(res, 'Data berhasil diambil (cache deduped)', data);
      } catch (promiseErr) {
        console.error('Deduped Promise Error:', promiseErr);
      }
    }

    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return errorResponse(res, 'Google API Key is not configured on the server', 500);
    }

    // 3. Daftarkan promise fetch data
    const fetchPromise = (async () => {
      try {
        const googleUrl = 'https://maps.googleapis.com/maps/api/place/nearbysearch/json';
        const response = await axios.get(googleUrl, {
          params: {
            location: `${lat},${lng}`,
            radius: radius || 1500,
            type: type || 'restaurant',
            keyword: keyword || name,
            key: apiKey,
          },
        });

        if (response.data.status && response.data.status !== 'OK' && response.data.status !== 'ZERO_RESULTS') {
          throw new Error(`Google API Error: ${response.data.status} - ${response.data.error_message || ''}`);
        }

        const rawResults = response.data.results || [];

        const places = rawResults.map((item: any) => ({
          place_id: item.place_id,
          name: item.name,
          vicinity: item.vicinity,
          koordinat: {
            lat: item.geometry?.location?.lat,
            lng: item.geometry?.location?.lng,
          },
          items: [], // Placeholder items agar sesuai dengan standar response format
        }));

        // Simpan hasil pencarian ke Redis Cache dengan expiry 1 jam (3600 detik)
        try {
          await redisClient.set(cacheKey, JSON.stringify(places), { EX: 3600 });
        } catch (cacheSetErr) {
          console.error('Redis SET Error:', cacheSetErr);
        }

        return places;
      } finally {
        // Hapus promise dari map setelah selesai agar tidak mengunci request masa depan
        promiseMap.delete(cacheKey);
      }
    })();

    // Masukkan ke map deduping
    promiseMap.set(cacheKey, fetchPromise);

    const places = await fetchPromise;
    return successResponse(res, 'Data berhasil diambil', places);
  } catch (error: any) {
    return errorResponse(res, 'Gagal mengambil data tempat makan terdekat', 500, error.message || error);
  }
};

export const getRecommendedPlaces = async (req: Request, res: Response) => {
  try {
    const { lat, lng, radius } = req.query;

    if (!lat || !lng) {
      return errorResponse(res, 'Latitude (lat) and Longitude (lng) are required', 400);
    }

    // Bulatkan koordinat ke 3 desimal (~111m) untuk keakuratan cache key
    const latRounded = roundCoordinate(Number(lat));
    const lngRounded = roundCoordinate(Number(lng));
    
    // Gunakan parameter lain (radius) ke dalam cacheKey agar pencarian unik
    const cacheKey = `places:recommended:${latRounded}:${lngRounded}:${radius || 1500}`;

    // 1. Coba ambil data dari Redis Cache
    try {
      const cachedData = await redisClient.get(cacheKey);
      if (cachedData) {
        return successResponse(res, 'Data rekomendasi berhasil diambil (cache)', JSON.parse(cachedData));
      }
    } catch (cacheErr) {
      // Graceful degradation: Log error jika Redis down, tapi lanjutkan proses fetch original
      console.error('Redis GET Error (recommended):', cacheErr);
    }

    // 2. Cek Promise Deduping Map untuk mencegah Cache Stampede
    if (promiseMap.has(cacheKey)) {
      try {
        const data = await promiseMap.get(cacheKey);
        return successResponse(res, 'Data rekomendasi berhasil diambil (cache deduped)', data);
      } catch (promiseErr) {
        console.error('Deduped Promise Error (recommended):', promiseErr);
      }
    }

    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return errorResponse(res, 'Google API Key is not configured on the server', 500);
    }

    // 3. Daftarkan promise fetch data
    const fetchPromise = (async () => {
      try {
        const googleUrl = 'https://maps.googleapis.com/maps/api/place/nearbysearch/json';
        const response = await axios.get(googleUrl, {
          params: {
            location: `${lat},${lng}`,
            radius: radius || 1500,
            type: 'restaurant',
            key: apiKey,
          },
        });

        if (response.data.status && response.data.status !== 'OK' && response.data.status !== 'ZERO_RESULTS') {
          throw new Error(`Google API Error: ${response.data.status} - ${response.data.error_message || ''}`);
        }

        const rawResults = response.data.results || [];

        // Filter: rating >= 4.0 dan user_ratings_total > 0
        const filteredResults = rawResults.filter((item: any) => 
          item.rating !== undefined && item.rating >= 4.0 &&
          item.user_ratings_total !== undefined && item.user_ratings_total > 0
        );

        // Sort: rating desc, jika sama, user_ratings_total desc
        filteredResults.sort((a: any, b: any) => {
          if (b.rating !== a.rating) {
            return b.rating - a.rating;
          }
          return b.user_ratings_total - a.user_ratings_total;
        });

        const places = filteredResults.map((item: any) => ({
          place_id: item.place_id,
          name: item.name,
          vicinity: item.vicinity,
          koordinat: {
            lat: item.geometry?.location?.lat,
            lng: item.geometry?.location?.lng,
          },
          rating: item.rating,
          user_ratings_total: item.user_ratings_total,
          items: [], // Placeholder items agar sesuai dengan standar response format
        }));

        // Simpan hasil pencarian ke Redis Cache dengan expiry 1 jam (3600 detik)
        try {
          await redisClient.set(cacheKey, JSON.stringify(places), { EX: 3600 });
        } catch (cacheSetErr) {
          console.error('Redis SET Error (recommended):', cacheSetErr);
        }

        return places;
      } finally {
        // Hapus promise dari map setelah selesai agar tidak mengunci request masa depan
        promiseMap.delete(cacheKey);
      }
    })();

    // Masukkan ke map deduping
    promiseMap.set(cacheKey, fetchPromise);

    const places = await fetchPromise;
    return successResponse(res, 'Data rekomendasi berhasil diambil', places);
  } catch (error: any) {
    return errorResponse(res, 'Gagal mengambil data rekomendasi tempat makan', 500, error.message || error);
  }
};

export const searchPlaces = async (req: Request, res: Response) => {
  try {
    const { lat, lng, type, radius } = req.query;

    if (!lat || !lng || !type) {
      return errorResponse(res, 'Latitude (lat), Longitude (lng), and Type (type) are required', 400);
    }

    if (type !== 'food' && type !== 'drink') {
      return errorResponse(res, 'Type must be either "food" or "drink"', 400);
    }

    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return errorResponse(res, 'Google API Key is not configured on the server', 500);
    }

    let includedTypes: string[] = [];
    if (type === 'food') {
      includedTypes = ['restaurant', 'fast_food_restaurant', 'meal_delivery', 'meal_takeaway'];
    } else {
      includedTypes = ['cafe', 'coffee_shop', 'bar'];
    }

    const googleUrl = 'https://places.googleapis.com/v1/places:searchNearby';
    const response = await axios.post(
      googleUrl,
      {
        includedTypes,
        maxResultCount: 20,
        locationRestriction: {
          circle: {
            center: {
              latitude: parseFloat(lat as string),
              longitude: parseFloat(lng as string),
            },
            radius: parseInt(radius as string) || 1500,
          },
        },
      },
      {
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress,places.primaryType,places.location,places.rating',
        },
      }
    );

    const rawPlaces = response.data.places || [];

    const places = rawPlaces.map((item: any) => ({
      place_id: item.id,
      name: item.displayName?.text || '',
      vicinity: item.formattedAddress || '',
      koordinat: {
        lat: item.location?.latitude,
        lng: item.location?.longitude,
      },
      primaryType: item.primaryType || '',
      rating: item.rating,
      items: [], // Placeholder items agar sesuai dengan standar response format
    }));

    return successResponse(res, 'Data berhasil diambil', places);
  } catch (error: any) {
    return errorResponse(
      res,
      'Gagal melakukan pencarian tempat',
      500,
      error.response?.data?.error?.message || error.message || error
    );
  }
};

export const getPlaceDetails = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    if (!id) {
      return errorResponse(res, 'Place ID (id) is required', 400);
    }

    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return errorResponse(res, 'Google API Key is not configured on the server', 500);
    }

    const googleUrl = `https://places.googleapis.com/v1/places/${id}`;
    const response = await axios.get(googleUrl, {
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'id,displayName,formattedAddress,location,primaryType,rating,nationalPhoneNumber,regularOpeningHours,websiteUri,userRatingCount,reviews,photos',
      },
    });

    const item = response.data;

    const placeDetails = {
      place_id: item.id,
      name: item.displayName?.text || '',
      formatted_address: item.formattedAddress || '',
      formatted_phone_number: item.nationalPhoneNumber || '',
      opening_hours: item.regularOpeningHours || null,
      website: item.websiteUri || '',
      rating: item.rating || null,
      user_ratings_total: item.userRatingCount || 0,
      reviews: item.reviews || [],
      photos: item.photos || [],
      vicinity: item.formattedAddress || '',
      koordinat: {
        lat: item.location?.latitude,
        lng: item.location?.longitude,
      },
      primaryType: item.primaryType || '',
      items: [], // Placeholder items agar sesuai dengan standar response format
    };

    return successResponse(res, 'Detail tempat berhasil diambil', placeDetails);
  } catch (error: any) {
    return errorResponse(
      res,
      'Gagal mengambil detail tempat',
      500,
      error.response?.data?.error?.message || error.message || error
    );
  }
};

export const proxyImage = async (req: Request, res: Response) => {
  try {
    let name = '';
    if (Array.isArray(req.params.name)) {
      name = req.params.name.join('/');
    } else if (typeof req.params.name === 'string') {
      name = req.params.name;
    } else {
      const fallback = req.params['0'];
      if (Array.isArray(fallback)) {
        name = fallback.join('/');
      } else if (typeof fallback === 'string') {
        name = fallback;
      }
    }

    if (!name) {
      return errorResponse(res, 'Media name is required', 400);
    }

    const apiKey = process.env.GOOGLE_API_KEY;
    if (!apiKey) {
      return errorResponse(res, 'Google API Key is not configured on the server', 500);
    }

    const maxHeightPx = req.query.maxHeightPx || '400';
    const maxWidthPx = req.query.maxWidthPx || '400';

    const googleUrl = `https://places.googleapis.com/v1/${name}/media`;

    const response = await axios.get(googleUrl, {
      params: {
        maxHeightPx,
        maxWidthPx,
        key: apiKey,
      },
      responseType: 'stream',
    });

    const contentTypeHeader = response.headers['content-type'];
    const contentType = typeof contentTypeHeader === 'string' ? contentTypeHeader : 'image/jpeg';
    res.setHeader('Content-Type', contentType);

    response.data.pipe(res);
  } catch (error: any) {
    let googleError = error.message || error;
    if (error.response?.data && typeof error.response.data.on === 'function') {
      try {
        let errorData = '';
        for await (const chunk of error.response.data) {
          errorData += chunk;
        }
        const parsed = JSON.parse(errorData);
        if (parsed.error?.message) {
          googleError = parsed.error.message;
        } else {
          googleError = errorData;
        }
      } catch (e) {
        // failed to parse or read, fallback to error.message
      }
    }
    const statusCode = error.response?.status || 500;
    return errorResponse(
      res,
      'Gagal mengambil gambar dari Google Places',
      statusCode,
      googleError
    );
  }
};


