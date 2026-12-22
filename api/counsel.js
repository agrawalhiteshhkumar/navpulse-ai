const fs = require('fs');
const path = require('path');

// Load static formulary knowledge safely
let formularyData = null;
try {
  const filePath = path.join(process.cwd(), 'lib', 'formulary.json');
  if (fs.existsSync(filePath)) {
    formularyData = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
} catch (e) {
  console.warn('Formulary local cache load warning:', e.message);
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const { query, language = 'en' } = req.body || {};
  if (!query || typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({ error: 'Query prompt is required.' });
  }

  const cleanQuery = query.trim();
  const lowerQuery = cleanQuery.toLowerCase();

  // GATE 1 & 2: EMERGENCY TRIAGE AND RISK ASSESSMENT
  let riskTier = 'TIER 1: INFORMATION';
  let riskColor = 'green';
  let isEmergency = false;

  const emergencyKeywords = [
    'swelling of lips', 'hives', 'anaphylaxis', 'trouble breathing',
    'chest pain', 'sildenafil', 'sorbitrate', 'isosorbide',
    'overdose', 'high fever and agitation', 'serotonin', 'severe bleeding'
  ];

  const urgentKeywords = [
    'warfarin', 'bleeding', 'paracetamol 650mg together',
    'tramadol', 'fluoxetine', 'tremors'
  ];

  const cautionKeywords = [
    'stop amoxicillin', 'stop antibiotic', 'missed dose', 'forgot',
    'ciprofloxacin with milk', 'calcium', 'omeprazole', 'clopidogrel',
    'spironolactone', 'potassium', 'alcohol', 'zolpidem', 'crush'
  ];

  if (emergencyKeywords.some(kw => lowerQuery.includes(kw))) {
    riskTier = 'TIER 4: EMERGENCY';
    riskColor = 'red';
    isEmergency = true;
  } else if (urgentKeywords.some(kw => lowerQuery.includes(kw))) {
    riskTier = 'TIER 3: URGENT';
    riskColor = 'orange';
  } else if (cautionKeywords.some(kw => lowerQuery.includes(kw))) {
    riskTier = 'TIER 2: CAUTION';
    riskColor = 'yellow';
  }

  // GATE 3: FORMULARY LOOKUP
  let matchedMonograph = null;
  if (formularyData && formularyData.monographs) {
    for (const [key, monograph] of Object.entries(formularyData.monographs)) {
      if (lowerQuery.includes(key.toLowerCase())) {
        matchedMonograph = monograph;
        break;
      }
    }
  }

  // API CREDENTIALS CHECK
  const API_KEY = (process.env.GEMINI_API_KEY || '').trim();
  if (!API_KEY) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not configured in Vercel.' });
  }

  // GATE 4: CONSTRAINED INFERENCE PROMPT (Matched to index.html schema)
  const prompt = `You are NAVPULSE AI, a clinical medication counselling decision support system for pharmacists adhering to Good Pharmacy Practice (GPP), the National Formulary of India (NFI 6th Ed), and Indian Pharmacopoeia (IP 2022).

Evaluate the following clinical scenario:
"${cleanQuery}"

Language requested: ${language === 'mr' ? 'Marathi (मराठी)' : 'English'}
Assigned Risk Tier: ${riskTier}
Formulary Data: ${matchedMonograph ? JSON.stringify(matchedMonograph) : 'General NFI/IP clinical pharmacology reference'}

Return ONLY a valid JSON object matching this exact schema (no markdown, no code fences):
{
  "drug_name": "Primary medicine(s) identified",
  "schedule": "Schedule H / H1 / OTC / Rx",
  "risk_tier": "${riskTier}",
  "risk_color": "${riskColor}",
  "is_emergency": ${isEmergency},
  "direct_answer": "Direct, concise clinical answer grounded in NFI/IP pharmacology.",
  "administration": "Exact timing with food/water and administration instructions.",
  "precautions": "Key interactions, contraindications, and safety precautions.",
  "side_effects": "Common expected side effects.",
  "red_flags": "Warning signs requiring immediate medical attention.",
  "referral": "Appropriate referral level (e.g., Pharmacist / Prescriber / Emergency 108).",
  "referral_reason": "Brief clinical justification for the referral.",
  "teach_back_question": "One short comprehension check question for the patient.",
  "teach_back_options": [
    "Correct patient understanding option",
    "Common misconception option 1",
    "Common misconception option 2"
  ],
  "correct_option_index": 0,
  "evidence_monograph": {
    "source": "${matchedMonograph ? (matchedMonograph.source || 'National Formulary of India') : 'National Formulary of India (NFI)'}",
    "monograph_title": "${matchedMonograph ? matchedMonograph.monograph_title : 'Standard Formulary Clinical Review'}",
    "edition": "${matchedMonograph ? matchedMonograph.edition : 'NFI 6th Edition / IP 2022'}",
    "section": "${matchedMonograph ? matchedMonograph.section : 'Clinical Pharmacology Reference'}",
    "status": "${matchedMonograph ? 'Formulary Matched & Cross-Referenced' : 'Standard General Review'}"
  }
}`;

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${API_KEY}`;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': API_KEY
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json'
        }
      })
    });

    if (!response.ok) {
      const errText = await response.text();
      return res.status(response.status).json({ error: 'Gemini API call failed', details: errText });
    }

    const data = await response.json();
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const cleanedJson = rawText.replace(/```json/gi, '').replace(/```/g, '').trim();
    const parsed = JSON.parse(cleanedJson);

    return res.status(200).json(parsed);

  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
};
