const crypto = require('crypto');
const WebSocket = require('ws');

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const CHROMIUM_FULL_VERSION = '130.0.2849.68';
const CHROMIUM_MAJOR_VERSION = CHROMIUM_FULL_VERSION.split('.')[0];
const SEC_MS_GEC_VERSION = `1-${CHROMIUM_FULL_VERSION}`;
const WINDOWS_FILE_TIME_EPOCH = 11644473600n;

// 微软 Edge 全部泰语发音 + 中英自动切换默认音色
const AVAILABLE_VOICES = [
  { id: 'th-TH-PremwadeeNeural', lang: 'th-TH', gender: 'Female', name: 'Premwadee (泰语清晰女声·默认)' },
  { id: 'th-TH-AcharaNeural', lang: 'th-TH', gender: 'Female', name: 'Achara (泰语温柔自然女声)' },
  { id: 'th-TH-NiwatNeural', lang: 'th-TH', gender: 'Male', name: 'Niwat (泰语沉稳男声)' },
  { id: 'zh-CN-XiaoxiaoNeural', lang: 'zh-CN', gender: 'Female', name: '晓晓 (中文自动识别音色)' },
  { id: 'en-US-JennyNeural', lang: 'en-US', gender: 'Female', name: 'Jenny (英语自动识别音色)' }
];

function generateSecMsGec() {
  const currentUnixSeconds = BigInt(Math.floor(Date.now() / 1000));
  let ticks = (currentUnixSeconds + WINDOWS_FILE_TIME_EPOCH) * 10000000n;
  ticks = ticks - (ticks % 3000000000n);
  const strToHash = `${ticks}${TRUSTED_CLIENT_TOKEN}`;
  return crypto.createHash('sha256').update(strToHash, 'ascii').digest('hex').toUpperCase();
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function speedToRatePercent(speed) {
  const s = Math.max(0.5, Math.min(2.0, parseFloat(speed) || 1.0));
  const pct = Math.round((s - 1.0) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

// 自动检测文本语种并匹配对应音色（遇到泰语用泰语、遇到中文用中文、遇到英语用英语）
function detectVoiceByText(text, requestedVoice) {
  const str = String(text || '');
  const hasThai = /[\u0E00-\u0E7F]/.test(str);
  const hasChinese = /[\u4E00-\u9FFF]/.test(str);
  const hasEnglish = /[A-Za-z]/.test(str);

  const isValidThaiVoice = ['th-TH-PremwadeeNeural', 'th-TH-AcharaNeural', 'th-TH-NiwatNeural'].includes(requestedVoice);

  if (hasThai) {
    return isValidThaiVoice ? requestedVoice : 'th-TH-PremwadeeNeural';
  }
  if (hasChinese) {
    return 'zh-CN-XiaoxiaoNeural';
  }
  if (hasEnglish) {
    return 'en-US-JennyNeural';
  }
  return isValidThaiVoice ? requestedVoice : 'th-TH-PremwadeeNeural';
}

function synthesizeEdgeTts(text, voice, speed = 1.0) {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomBytes(16).toString('hex');
    const secMsGec = generateSecMsGec();
    const wsUrl = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}&ConnectionId=${requestId}`;

    const ws = new WebSocket(wsUrl, {
      headers: {
        'Pragma': 'no-cache',
        'Cache-Control': 'no-cache',
        'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR_VERSION}.0.0.0`
      }
    });

    const audioChunks = [];
    const timer = setTimeout(() => {
      try { ws.close(); } catch (e) {}
      reject(new Error('Edge TTS 合成超时'));
    }, 15000);

    ws.on('open', () => {
      const configMsg =
        `X-Timestamp:${new Date().toISOString()}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
              }
            }
          }
        });
      ws.send(configMsg);

      const langMatch = voice.match(/^([a-z]{2}-[A-Z]{2})/);
      const xmlLang = langMatch ? langMatch[1] : 'th-TH';
      const rateStr = speedToRatePercent(speed);
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${xmlLang}'><voice name='${escapeXml(voice)}'><prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${escapeXml(text)}</prosody></voice></speak>`;

      const ssmlMsg =
        `X-RequestId:${requestId}\r\n` +
        `Content-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${new Date().toISOString()}\r\n` +
        `Path:ssml\r\n\r\n${ssml}`;
      ws.send(ssmlMsg);
    });

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.from(data);
        const headerLen = buf.readUInt16BE(0);
        const headerStr = buf.subarray(2, 2 + headerLen).toString('utf8');
        if (headerStr.includes('Path:audio')) {
          audioChunks.push(buf.subarray(2 + headerLen));
        }
      } else {
        const msg = data.toString('utf8');
        if (msg.includes('Path:turn.end')) {
          clearTimeout(timer);
          ws.close();
          resolve(Buffer.concat(audioChunks));
        }
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

exports.handler = async function (event) {
  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 204, headers: corsHeaders, body: '' };
  }

  const qs = event.queryStringParameters || {};

  // 访问 ?list=1 时列举全部支持的泰语及中英音色
  if (qs.list === '1' || qs.voices === '1') {
    return {
      statusCode: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ voices: AVAILABLE_VOICES }, null, 2)
    };
  }

  try {
    let text = '';
    let requestedVoice = '';
    let speed = 1.0;

    if (event.httpMethod === 'POST' && event.body) {
      const payload = JSON.parse(event.body);
      text = payload.input || payload.text || '';
      requestedVoice = payload.voice || '';
      speed = payload.speed || 1.0;
    } else {
      text = qs.text || qs.input || '';
      requestedVoice = qs.voice || '';
      speed = qs.speed || 1.0;
    }

    if (!text.trim()) {
      return {
        statusCode: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          error: '请提供 text 参数',
          availableThaiVoices: AVAILABLE_VOICES.filter(v => v.lang === 'th-TH')
        })
      };
    }

    // 自动检测泰语 / 中文 / 英语
    const finalVoice = detectVoiceByText(text, requestedVoice);
    const mp3Buffer = await synthesizeEdgeTts(text.trim(), finalVoice, speed);

    return {
      statusCode: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'audio/mpeg',
        'X-Detected-Voice': finalVoice,
        'Cache-Control': 'public, max-age=86400'
      },
      body: mp3Buffer.toString('base64'),
      isBase64Encoded: true
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ error: err.message || 'TTS 合成失败' })
    };
  }
};
