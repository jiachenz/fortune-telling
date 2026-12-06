/**
 * API 模块 - 处理与大模型的通信
 * ==============================
 */

class ApiModule {
    constructor() {
        this.config = {
            apiKey: '',
            apiBase: 'https://openrouter.ai/api/v1',
            model: 'stepfun/step-3.5-flash:free'
        };
        this.useProxy = true;
        this.proxyBase = '/api';
        this.useStream = true;
        this.streamAvailable = false; // 流式端点是否可用
        this.quotaLimits = null;      // 服务端限额 { readingsPerDay, followupsPerCast }
    }

    deviceId() {
        return window.appStorage ? window.appStorage.getDeviceId() : null;
    }

    async invalidQuestionResult(response) {
        const data = await response.clone().json().catch(() => ({}));
        if (!data.invalidQuestion) return null;
        return { success: false, invalidQuestion: true, error: data.error };
    }

    // 深度解读未登录（401）或次数不足（402）
    async deepRequiredResult(response) {
        if (response.status !== 401 && response.status !== 402) return null;
        const data = await response.clone().json().catch(() => ({}));
        return data.deepRequired ? { success: false, deepRequired: true, error: data.error } : null;
    }

    async quotaResult(response) {
        const data = await response.json().catch(() => ({}));
        return {
            success: false,
            quotaExceeded: true,
            kind: data.kind,
            tier: data.tier,
            error: data.error || '今日免费次数已用完'
        };
    }

    /**
     * 检查后端代理是否可用
     */
    async checkProxyAvailable() {
        try {
            const response = await fetch(`${this.proxyBase}/health`, { method: 'GET' });
            if (response.ok) {
                const data = await response.json();
                this.useProxy = data.hasApiKey;
                this.quotaLimits = data.quota && data.quota.enabled ? data.quota : null;
                // 检测流式端点
                this.streamAvailable = await this.checkStreamAvailable();
                return data.hasApiKey;
            }
            return false;
        } catch (error) {
            console.log('后端代理不可用');
            this.useProxy = false;
            this.streamAvailable = false;
            return false;
        }
    }

    /**
     * 检查流式端点是否可用
     */
    async checkStreamAvailable() {
        try {
            const response = await fetch(`${this.proxyBase}/interpret-stream`, {
                method: 'OPTIONS'
            });
            return response.ok || response.status === 204;
        } catch (error) {
            return false;
        }
    }

    saveConfig(config) {
        this.config = {
            apiKey: config.apiKey || this.config.apiKey,
            apiBase: config.apiBase || 'https://openrouter.ai/api/v1',
            model: config.model || 'stepfun/step-3.5-flash:free'
        };
        localStorage.setItem('fortune_api_config', JSON.stringify(this.config));
    }

    loadConfig() {
        const saved = localStorage.getItem('fortune_api_config');
        if (saved) {
            this.config = JSON.parse(saved);
        }
        return this.config;
    }

    hasApiKey() {
        return this.useProxy || !!this.config.apiKey;
    }

    getConfig() {
        return {
            ...this.config,
            useProxy: this.useProxy,
            useStream: this.useStream && this.streamAvailable
        };
    }

    /**
     * 起卦前预检；无后端、超时或出错时返回 { verdict: 'skip' }，调用方直接进入起卦
     */
    async precheck(question) {
        if (!this.useProxy) return { verdict: 'skip' };
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 12000);
            const response = await fetch(`${this.proxyBase}/precheck`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({ question, deviceId: this.deviceId() })
            });
            clearTimeout(timeoutId);
            if (!response.ok) return { verdict: 'skip' };
            return await response.json();
        } catch (error) {
            return { verdict: 'skip' };
        }
    }

    /**
     * 前端规则拦截后补记一次计数（不发送所问内容），不等待结果
     */
    countRejectedQuestion(kind) {
        if (!this.useProxy) return;
        fetch(`${this.proxyBase}/precheck`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            keepalive: true,
            body: JSON.stringify({ kind, rejectedLocally: true })
        }).catch(() => {});
    }

    /**
     * 流式获取解卦
     */
    async getInterpretationStream(hexagramData, userQuestion, yaoResults, onChunk, onComplete, onError, extra = {}) {
        let fullContent = '';
        let unclear = false;
        let memory = 0;
        let completed = false;
        
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 120000); // 120秒超时

            const response = await fetch(`${this.proxyBase}/interpret-stream`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    hexagramData,
                    userQuestion,
                    yaoResults,
                    history: extra.history,
                    followUp: extra.followUp,
                    mode: extra.mode,
                    historyId: extra.historyId,
                    deviceId: this.deviceId()
                })
            });

            clearTimeout(timeoutId);

            if (response.status === 429) {
                return await this.quotaResult(response);
            }

            const deepRequired = await this.deepRequiredResult(response);
            if (deepRequired) return deepRequired;

            if (response.status === 400) {
                const invalid = await this.invalidQuestionResult(response);
                if (invalid) return invalid;
            }

            if (!response.ok) {
                throw new Error(`请求失败: ${response.status}`);
            }

            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = ''; // 缓冲区处理不完整的数据

            while (true) {
                const { done, value } = await reader.read();
                if (done) break;

                // 将新数据追加到缓冲区
                buffer += decoder.decode(value, { stream: true });
                
                // 按换行符分割，保留最后一个可能不完整的部分
                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    const trimmedLine = line.trim();
                    if (!trimmedLine) continue;
                    
                    if (trimmedLine.startsWith('data: ')) {
                        const data = trimmedLine.slice(6);
                        if (data === '[DONE]') continue;
                        
                        try {
                            const parsed = JSON.parse(data);
                            if (parsed.unclear) unclear = true;
                            if (parsed.memory) memory = parsed.memory;
                            // 正文已结束，连接还会留着给会员提炼卦缘
                            if (parsed.end && !completed) {
                                completed = true;
                                onComplete(fullContent, { unclear, memory });
                            }
                            if (parsed.content) {
                                fullContent += parsed.content;
                                onChunk(parsed.content, fullContent);
                            }
                            if (parsed.error) {
                                throw new Error(parsed.error);
                            }
                        } catch (e) {
                            // JSON 解析失败，可能是不完整的数据，忽略
                        }
                    }
                }
            }
            
            // 处理缓冲区中剩余的数据
            if (buffer.trim().startsWith('data: ')) {
                const data = buffer.trim().slice(6);
                if (data !== '[DONE]') {
                    try {
                        const parsed = JSON.parse(data);
                        if (parsed.content) {
                            fullContent += parsed.content;
                            onChunk(parsed.content, fullContent);
                        }
                    } catch (e) {}
                }
            }

            if (!completed) onComplete(fullContent, { unclear, memory });
            return { success: true, content: fullContent, unclear, memory };

        } catch (error) {
            if (completed) return { success: true, content: fullContent, unclear, memory };
            console.error('流式请求失败:', error);
            const isTimeout = error.name === 'AbortError';
            onError(isTimeout ? 'AI 响应超时' : error.message);
            return { success: false, error: error.message, useLocal: true };
        }
    }

    /**
     * 普通方式获取解卦
     */
    async getInterpretation(hexagramData, userQuestion, yaoResults, extra = {}) {
        let proxyResult = null;
        if (this.useProxy) {
            proxyResult = await this.getInterpretationViaProxy(hexagramData, userQuestion, yaoResults, extra);
            if (proxyResult.success || proxyResult.invalidQuestion || proxyResult.deepRequired) return proxyResult;
        }

        if (this.config.apiKey) {
            return await this.getInterpretationDirect(hexagramData, userQuestion, yaoResults, extra);
        }

        if (proxyResult && proxyResult.quotaExceeded) return proxyResult;
        return { success: false, error: '未配置 API Key' };
    }

    async getInterpretationViaProxy(hexagramData, userQuestion, yaoResults, extra = {}) {
        try {
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 15000);

            const response = await fetch(`${this.proxyBase}/interpret`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: controller.signal,
                body: JSON.stringify({
                    hexagramData,
                    userQuestion,
                    yaoResults,
                    history: extra.history,
                    followUp: extra.followUp,
                    mode: extra.mode,
                    deviceId: this.deviceId()
                })
            });

            clearTimeout(timeoutId);
            if (response.status === 429) {
                return await this.quotaResult(response);
            }
            const deepRequired = await this.deepRequiredResult(response);
            if (deepRequired) return deepRequired;
            const data = await response.json();
            
            if (data.invalidQuestion) {
                return { success: false, invalidQuestion: true, error: data.error };
            }

            if (data.useLocal) {
                return { success: false, error: data.error, useLocal: true };
            }
            
            if (!response.ok || !data.success) {
                throw new Error(data.error || `请求失败: ${response.status}`);
            }

            return { success: true, content: data.content, unclear: !!data.unclear, memory: data.memory || 0 };

        } catch (error) {
            const isTimeout = error.name === 'AbortError';
            return {
                success: false,
                error: isTimeout ? 'AI 响应超时' : error.message,
                useLocal: true
            };
        }
    }

    async getInterpretationDirect(hexagramData, userQuestion, yaoResults, extra = {}) {
        const promptMod = typeof FortunePrompt !== 'undefined' ? FortunePrompt : null;
        const followUp = extra.followUp || '';
        const prompt = promptMod
            ? promptMod.buildUserPrompt(hexagramData, userQuestion, yaoResults, extra)
            : this.buildPrompt(hexagramData, userQuestion, yaoResults);
        const system = promptMod
            ? promptMod.buildSystemPrompt({ followUp })
            : '你是周易六爻解卦者。用Markdown回答，象意启发，紧扣所问，避免绝对断言。';

        try {
            const response = await fetch(`${this.config.apiBase}/chat/completions`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.config.apiKey}`
                },
                body: JSON.stringify({
                    model: this.config.model,
                    messages: [
                        { role: 'system', content: system },
                        { role: 'user', content: prompt }
                    ],
                    temperature: 0.7,
                    max_tokens: 16000
                })
            });

            if (!response.ok) {
                throw new Error(`API请求失败: ${response.status}`);
            }

            const data = await response.json();
            const content = data.choices[0].message.content;
            if (promptMod) {
                const stripped = promptMod.stripUnclearMark(content);
                return { success: true, content: stripped.content, unclear: stripped.unclear };
            }
            return { success: true, content };

        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    buildPrompt(hexagramData, userQuestion, yaoResults, extra = {}) {
        if (typeof FortunePrompt !== 'undefined') {
            return FortunePrompt.buildUserPrompt(hexagramData, userQuestion, yaoResults, extra);
        }

        const yaoDetails = yaoResults.map((yao, i) => {
            const position = ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][i];
            const typeText = yao.type === 'yang' ? '阳爻' : '阴爻';
            const movingText = yao.moving ? '（动爻）' : '';
            return `${position}：${typeText}${movingText}`;
        }).join('\n');

        return `**求问：** ${userQuestion}

**卦象：** ${hexagramData.main.name}${hexagramData.changed ? ' → ' + hexagramData.changed.name : ''}
${hexagramData.main.nature ? `**卦辞：** ${hexagramData.main.nature}` : ''}

**六爻：**
${yaoDetails}

请用Markdown格式回答。象意启发，紧扣所问字面，不要把小事写成终局。包含：## 卦象总览、## 针对所问、## 行动指引、## 智者箴言（用引用格式）。`;
    }

    generateLocalInterpretation(hexagramData, userQuestion, yaoResults) {
        const { main, changed, hasMoving, movingPositions } = hexagramData;
        
        let text = `## 卦象总览\n\n`;
        text += `所得为 **「${main.name}」**`;
        if (main.trigramText) text += `（${main.trigramText}）`;
        if (main.nature) text += `，卦辞：*「${main.nature}」*`;
        text += `。本卦看当前处境`;
        if (hasMoving && changed) {
            text += `，动爻看转折，变卦 **「${changed.name}」** 看趋向`;
        } else {
            text += `；六爻安静，事态尚未起变`;
        }
        text += `。`;
        const g = hexagramData.ganzhi;
        if (g && (g.month || g.day)) {
            text += `结合 **起卦日辰**（月建 ${g.month || '—'}、日辰 ${g.day || '—'}），看当月气势与当日旺衰应期，这是六爻用时，不是排八字。`;
        }
        text += `\n\n`;
        
        if (hasMoving && changed) {
            text += `动爻位于${movingPositions.map(p => ['初爻', '二爻', '三爻', '四爻', '五爻', '上爻'][p-1]).join('、')}。\n\n`;
        }
        
        text += `## 针对所问\n\n关于「${userQuestion}」：\n\n`;
        
        const yangCount = yaoResults.filter(y => y.type === 'yang').length;
        if (yangCount >= 4) {
            text += `此卦阳气偏旺，**倾向**可以主动推进，但仍须看具体条件是否已经具备。\n\n`;
        } else if (yangCount <= 2) {
            text += `此卦阴气较重，**倾向**先收敛蓄势，以静制动，而不是把眼下的停顿写成终局。\n\n`;
        } else {
            text += `此卦阴阳较均衡，**倾向**按既定节奏推进，边走边校正。\n\n`;
        }
        
        text += `## 行动指引\n\n- **宜**：把问题收回到你真正在问的那一层，做一件具体、可验证的小事\n- **宜**：对照本卦处境与变卦趋向，再决定进还是守\n- **忌**：把一次起伏说成整件事的结束\n\n`;
        text += `## 智者箴言\n\n> 观象所以知几，知几所以能决。卦象帮你看清处境，决定仍在自己手里。`;
        
        return text;
    }

    generateLocalFollowUp(hexagramData, userQuestion, followUp) {
        const name = (hexagramData.main && hexagramData.main.name) || '此卦';
        return `## 直接回答\n\n关于「${followUp}」：这件事仍落在 **「${name}」** 里，需要把新条件收进原问「${userQuestion}」来看，而不是另起一卦，更不宜把补充条件写成终局。\n\n## 行动调整\n\n- 先确认这个条件有没有改变你真正要问的那一层\n- 再按本卦处境、动爻转折来微调下一步，留一点观察的余地`;
    }
}

window.ApiModule = ApiModule;
