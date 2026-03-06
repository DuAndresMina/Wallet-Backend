import Tesseract from 'tesseract.js';

/**
 * Process receipt image using Tesseract OCR
 * Extracts amount, date, and suggests category
 */
export async function processReceiptOCR(imageBuffer) {
    try {
        const result = await Tesseract.recognize(imageBuffer, 'spa', {
            logger: m => console.log(`OCR: ${m.status} ${Math.round(m.progress * 100)}%`)
        });

        const text = result.data.text;

        // Extract data from OCR text
        const extractedData = {
            raw_text: text,
            amount: extractAmount(text),
            date: extractDate(text),
            suggested_category: suggestCategory(text),
            confidence: result.data.confidence
        };

        return extractedData;
    } catch (error) {
        console.error('OCR processing error:', error);
        throw error;
    }
}

/**
 * Extract monetary amount from text
 * Handles formats: $1,234,567 | $1.234.567 | 1234567 COP
 */
function extractAmount(text) {
    const patterns = [
        /\$\s*([\d.,]+)/g,           // $1,234.56 or $1.234,56
        /TOTAL\s*:?\s*\$?\s*([\d.,]+)/gi,
        /VALOR\s*:?\s*\$?\s*([\d.,]+)/gi,
        /([\d.,]+)\s*COP/gi,
        /([\d.,]+)\s*USD/gi
    ];

    for (const pattern of patterns) {
        const matches = [...text.matchAll(pattern)];
        if (matches.length > 0) {
            // Get the largest amount (likely the total)
            let maxAmount = 0;
            for (const match of matches) {
                const amount = parseAmount(match[1]);
                if (amount > maxAmount) {
                    maxAmount = amount;
                }
            }
            if (maxAmount > 0) {
                return maxAmount;
            }
        }
    }

    return null;
}

/**
 * Parse amount string to number
 */
function parseAmount(amountStr) {
    // Remove spaces
    let clean = amountStr.replace(/\s/g, '');

    // Determine decimal separator
    // Colombian format: 1.234.567,89
    // US format: 1,234,567.89

    const lastComma = clean.lastIndexOf(',');
    const lastDot = clean.lastIndexOf('.');

    if (lastComma > lastDot) {
        // Colombian format: comma is decimal separator
        clean = clean.replace(/\./g, '').replace(',', '.');
    } else {
        // US format: dot is decimal separator
        clean = clean.replace(/,/g, '');
    }

    return parseFloat(clean) || 0;
}

/**
 * Extract date from text
 * Handles formats: DD/MM/YYYY | DD-MM-YYYY | YYYY-MM-DD
 */
function extractDate(text) {
    const patterns = [
        /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/,  // DD/MM/YYYY or DD-MM-YYYY
        /(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/,  // YYYY-MM-DD
        /(\d{1,2})\s+(?:de\s+)?([a-zA-Z]+)\s+(?:de\s+)?(\d{4})/i  // 15 de Enero de 2024
    ];

    for (const pattern of patterns) {
        const match = text.match(pattern);
        if (match) {
            try {
                let year, month, day;

                if (match[1].length === 4) {
                    // YYYY-MM-DD format
                    year = parseInt(match[1]);
                    month = parseInt(match[2]);
                    day = parseInt(match[3]);
                } else if (isNaN(parseInt(match[2]))) {
                    // Text month format
                    const monthNames = {
                        'enero': 1, 'febrero': 2, 'marzo': 3, 'abril': 4,
                        'mayo': 5, 'junio': 6, 'julio': 7, 'agosto': 8,
                        'septiembre': 9, 'octubre': 10, 'noviembre': 11, 'diciembre': 12
                    };
                    day = parseInt(match[1]);
                    month = monthNames[match[2].toLowerCase()] || 1;
                    year = parseInt(match[3]);
                } else {
                    // DD/MM/YYYY format
                    day = parseInt(match[1]);
                    month = parseInt(match[2]);
                    year = parseInt(match[3]);
                }

                const date = new Date(year, month - 1, day);
                return date.toISOString().split('T')[0];
            } catch (e) {
                continue;
            }
        }
    }

    return null;
}

/**
 * Suggest category based on keywords in text
 */
function suggestCategory(text) {
    const textLower = text.toLowerCase();

    const categoryKeywords = {
        'Alimentación': ['restaurante', 'comida', 'almuerzo', 'cena', 'desayuno', 'café', 'panadería', 'mercado'],
        'Comida': ['rappi', 'ifood', 'domicilio', 'delivery', 'mcdonald', 'burger', 'pizza', 'sushi'],
        'Transporte': ['uber', 'taxi', 'bus', 'metro', 'gasolina', 'combustible', 'parqueadero', 'peaje'],
        'Servicios': ['energía', 'agua', 'gas', 'internet', 'teléfono', 'celular', 'netflix', 'spotify'],
        'Entretenimiento': ['cine', 'teatro', 'concierto', 'bar', 'discoteca', 'juego', 'gaming'],
        'Salud': ['farmacia', 'droguería', 'médico', 'clínica', 'hospital', 'laboratorio', 'eps'],
        'EPS': ['eps', 'salud', 'cita médica', 'consulta'],
        'Gym': ['gym', 'gimnasio', 'fitness', 'crossfit', 'spinning'],
        'Educación': ['universidad', 'colegio', 'curso', 'libro', 'papelería'],
        'Ropa': ['ropa', 'calzado', 'zapatos', 'camiseta', 'pantalón', 'vestido'],
        'Hogar': ['homecenter', 'ferretería', 'mueble', 'decoración', 'electrodoméstico']
    };

    for (const [category, keywords] of Object.entries(categoryKeywords)) {
        for (const keyword of keywords) {
            if (textLower.includes(keyword)) {
                return category;
            }
        }
    }

    return null;
}

export default { processReceiptOCR };
