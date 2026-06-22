import { GoogleGenAI } from '@google/genai';

export interface ExtractedSearchParams {
  search_keyword: string;
  price_level: number;
  is_open_now: boolean;
  friendly_reply: string;
}

let aiInstance: GoogleGenAI | null = null;

const getAiClient = (): GoogleGenAI => {
  if (!aiInstance) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not defined in environment variables');
    }
    aiInstance = new GoogleGenAI({ apiKey });
  }
  return aiInstance;
};

const systemPrompt = `Kamu adalah asisten pencari makanan. Analisis permintaan pengguna berikut dan ekstrak menjadi objek JSON dengan struktur pasti seperti ini:
{
    "search_keyword": "Kombinasi jenis makanan dan suasana. Contoh: 'Mie ayam pedas', 'Cafe cozy untuk nugas'",
    "price_level": "Angka 1 sampai 4. (1: murah, 2: menengah, 3: mahal, 4: sangat mahal. Default: 2)",
    "is_open_now": "true atau false, apakah pengguna menyiratkan ingin makan sekarang",
    "friendly_reply": "1 kalimat balasan kasual yang asik dari AI untuk merespon pengguna. Contoh: 'Wah, lagi pengen yang pedes-pedes ya? Ini beberapa mie ayam enak di dekatmu!'"
}`;

export const extractSearchParameters = async (prompt: string): Promise<ExtractedSearchParams> => {
  const ai = getAiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-2.5-flash',
    contents: prompt,
    config: {
      systemInstruction: systemPrompt,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          search_keyword: {
            type: 'STRING',
            description: "Kombinasi jenis makanan dan suasana. Contoh: 'Mie ayam pedas', 'Cafe cozy untuk nugas'",
          },
          price_level: {
            type: 'INTEGER',
            description: "Angka 1 sampai 4. (1: murah, 2: menengah, 3: mahal, 4: sangat mahal. Default: 2)",
          },
          is_open_now: {
            type: 'BOOLEAN',
            description: "true atau false, apakah pengguna menyiratkan ingin makan sekarang",
          },
          friendly_reply: {
            type: 'STRING',
            description: "1 kalimat balasan kasual yang asik dari AI untuk merespon pengguna.",
          },
        },
        required: ['search_keyword', 'price_level', 'is_open_now', 'friendly_reply'],
      },
    },
  });

  if (!response.text) {
    throw new Error('Gemini did not return any text response.');
  }

  return JSON.parse(response.text) as ExtractedSearchParams;
};
