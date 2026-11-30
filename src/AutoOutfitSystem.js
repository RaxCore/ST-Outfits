import { getContext } from "../../../../extensions.js";
import { extension_settings } from "../../../../extensions.js";

export class AutoOutfitSystem {
    constructor(outfitManager, userManager = null) {
        this.outfitManager = outfitManager;
        this.userManager = userManager; // NEU
        this.isEnabled = false;        this.systemPrompt = this.getDefaultPrompt();
        this.commandPattern = /outfit-system_(\w+)_([\w-]+)\(([^)]*)\)/g;
        this.isProcessing = false;
        this.consecutiveFailures = 0;
        this.maxConsecutiveFailures = 5;
        this.eventHandler = null;
        this.maxRetries = 3;
        this.retryDelay = 2000;
        this.currentRetryCount = 0;
        this.commandQueue = [];
        this.isProcessingQueue = false;
        
        // Track initialization state
        this.appInitialized = false;
    }

    getDefaultPrompt() {
        return `Analyze the actions, state, and descriptions of both the character and the user in the recent messages. Determine which clothing items and underwear they are currently wearing, putting on, or taking off.

IMPORTANT: Output commands as plain text, NOT as JSON.
Formats:
For character:
outfit-system_wear_<slot>("<item description>")
outfit-system_remove_<slot>()

For user:
user-outfit-system_wear_<slot>("<item description>")
user-outfit-system_remove_<slot>()

Available actions: wear, remove, change
Available clothing slots: headwear, topwear, topunderwear, bottomwear, bottomunderwear, footwear, footunderwear
Available accessory slots: head-accessory, ears-accessory, eyes-accessory, mouth-accessory, neck-accessory, body-accessory, arms-accessory, hands-accessory, waist-accessory, bottom-accessory, legs-accessory, foot-accessory

STRICT RULES:
1. NO FAKE EXAMPLES: Never invent or use clothing from prompt instructions. Only use items explicitly mentioned in the chat messages.
2. JUMPSUITS / DRESSES / FULL-BODY OUTFITS: If a one-piece outfit is worn (e.g. jumpsuit, dress, robe, bodysuit), set it as "topwear" and output a "remove" command for bottomwear (unless pants are worn underneath).
3. UNDERWEAR TRACKING:
   - If underwear (bra, panties, boxers, lingerie) is mentioned or changed, update "topunderwear" and "bottomunderwear".
   - If a character takes off their clothes down to bare skin / nude, output "remove" commands for all clothing and underwear slots.
   - If an outfit clearly replaces the previous clothes, update or remove the old items accordingly.
4. HAIR IS NOT HEADWEAR: Never put hairstyles or natural hair into headwear. Headwear is ONLY hats, caps, beanies, helmets, or hoods.
5. REMOVALS: If an item is taken off or described as bare/off, output a "remove" command for that slot.
6. If no clothing items or changes are mentioned for a person, do not output commands for that person.
7. If nothing changed or was described at all, output [none].
8. Always use the exact slot names listed above. Never invent new slot names.`;
    }

    enable() {
        if (this.isEnabled) return '[Outfit System] Auto outfit updates already enabled.';
        
        this.isEnabled = true;
        this.consecutiveFailures = 0;
        this.currentRetryCount = 0;
        this.setupEventListeners();
        return '[Outfit System] Auto outfit updates enabled.';
    }

    disable() {
        if (!this.isEnabled) return '[Outfit System] Auto outfit updates already disabled.';
        
        this.isEnabled = false;
        this.removeEventListeners();
        this.commandQueue = [];
        return '[Outfit System] Auto outfit updates disabled.';
    }

    setupEventListeners() {
        this.removeEventListeners();
        
        const { eventSource, event_types } = getContext();
        
        // Use MESSAGE_RECEIVED instead of CHARACTER_MESSAGE_RENDERED
        // This event fires when new messages are added to chat (before rendering)
        this.eventHandler = (data) => {
            // Only process AI messages (not user messages) and only after app is initialized
            if (this.isEnabled && !this.isProcessing && this.appInitialized && 
                data && !data.is_user) {
                console.log('[AutoOutfitSystem] New AI message received, processing...');
                setTimeout(() => {
                    this.processOutfitCommands().catch(error => {
                        console.error('Auto outfit processing failed:', error);
                        this.consecutiveFailures++;
                    });
                }, 1000); // Shorter delay since we're processing earlier
            }
        };
        
        eventSource.on(event_types.MESSAGE_RECEIVED, this.eventHandler);
        console.log('[AutoOutfitSystem] Event listener registered for MESSAGE_RECEIVED');
    }

    removeEventListeners() {
        if (this.eventHandler) {
            const { eventSource, event_types } = getContext();
            eventSource.off(event_types.MESSAGE_RECEIVED, this.eventHandler);
            this.eventHandler = null;
            console.log('[AutoOutfitSystem] Event listener removed');
        }
    }

    // Mark app as initialized to prevent processing of existing messages
    markAppInitialized() {
        if (!this.appInitialized) {
            this.appInitialized = true;
            console.log('[AutoOutfitSystem] App marked as initialized - will now process new AI messages');
        }
    }

    async processOutfitCommands() {
        if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
            this.disable();
            this.showPopup('Auto outfit updates disabled due to repeated failures.', 'error');
            return;
        }

        if (this.isProcessing) {
            console.log('[AutoOutfitSystem] Already processing, skipping');
            return;
        }
        
        this.isProcessing = true;
        this.currentRetryCount = 0;
        
        try {
            await this.processWithRetry();
        } catch (error) {
            console.error('Outfit command processing failed after retries:', error);
            this.consecutiveFailures++;
            this.showPopup(`Outfit check failed ${this.consecutiveFailures} time(s).`, 'error');
        } finally {
            this.isProcessing = false;
        }
    }

    async processWithRetry() {
        while (this.currentRetryCount < this.maxRetries) {
            try {
                this.showPopup(`Checking for outfit changes... (Attempt ${this.currentRetryCount + 1}/${this.maxRetries})`, 'info');
                
                await this.executeGenCommand();
                
                this.consecutiveFailures = 0;
                this.showPopup('Outfit check completed.', 'success');
                return; // Success!
                
            } catch (error) {
                this.currentRetryCount++;
                
                if (this.currentRetryCount < this.maxRetries) {
                    console.log(`[AutoOutfitSystem] Attempt ${this.currentRetryCount} failed, retrying in ${this.retryDelay}ms...`, error);
                    await this.delay(this.retryDelay);
                } else {
                    throw error; // All retries exhausted
                }
            }
        }
    }
    
    getOutfitStateString() {
        const { getContext } = SillyTavern ? { getContext: SillyTavern.getContext } : { getContext: () => ({}) };
        const context = (typeof getContext === 'function' ? getContext() : {}) || {};
        const charName = this.outfitManager.character || context.name2 || 'Character';
        const userName = context.name1 || 'User';

        let output = `Current recorded outfits in memory:\n\n**${charName}'s Current Outfit**\n`;

        // 1. Bot Clothing & Accessories
        const clothingSlots = ['headwear', 'topwear', 'topunderwear', 'bottomwear', 'bottomunderwear', 'footwear', 'footunderwear'];
        clothingSlots.forEach(slot => {
            const val = this.outfitManager.currentValues[slot] || 'None';
            const displaySlot = slot.replace('underwear', ' Underwear').replace(/^./, c => c.toUpperCase());
            output += `${displaySlot}: ${val}\n`;
        });

        output += `\n**${charName}'s Accessories**\n`;
        const accessorySlots = this.outfitManager.slots.filter(s => !clothingSlots.includes(s));
        accessorySlots.forEach(slot => {
            const val = this.outfitManager.currentValues[slot] || 'None';
            const displaySlot = slot.replace('-', ' ').replace('_', ' ').replace(/^./, c => c.toUpperCase());
            output += `${displaySlot}: ${val}\n`;
        });

        // 2. User Clothing & Accessories
        if (this.userManager) {
            output += `\n**${userName}'s Current Outfit**\n`;
            clothingSlots.forEach(slot => {
                const val = this.userManager.currentValues[slot] || 'None';
                const displaySlot = slot.replace('underwear', ' Underwear').replace(/^./, c => c.toUpperCase());
                output += `${displaySlot}: ${val}\n`;
            });

            output += `\n**${userName}'s Accessories**\n`;
            const userAccessorySlots = this.userManager.slots.filter(s => !clothingSlots.includes(s));
            userAccessorySlots.forEach(slot => {
                const val = this.userManager.currentValues[slot] || 'None';
                const displaySlot = slot.replace('-', ' ').replace('_', ' ').replace(/^./, c => c.toUpperCase());
                output += `${displaySlot}: ${val}\n`;
            });
        }

        return output;
    }

    async executeGenCommand() {
        const recentMessages = this.getLastMessages(7);
        if (!recentMessages.trim()) {
            throw new Error('No valid messages to process');
        }

        const { getContext } = SillyTavern ? { getContext: SillyTavern.getContext } : { getContext: () => ({}) };
        const context = (typeof getContext === 'function' ? getContext() : {}) || {};
        const charName = this.outfitManager.character || context.name2 || 'Character';
        const userName = context.name1 || 'User';

        const { generateRaw } = getContext();
        const currentOutfitBlock = this.getOutfitStateString();
        
        const dynamicPrompt = `You are an automated outfit detection tool.
Target Character: "${charName}" (use: outfit-system_...)
Target User: "${userName}" (use: user-outfit-system_...)

Your task: Read the recent messages, narrative text, and any [World state] / [Current scene] summary blocks. Extract all clothing items currently worn, changed, or described for ${charName} and ${userName}.

COMMAND SYNTAX:
- For ${charName}:
  outfit-system_wear_SLOT("Item Name")
  outfit-system_remove_SLOT()
- For ${userName}:
  user-outfit-system_wear_SLOT("Item Name")
  user-outfit-system_remove_SLOT()

AVAILABLE SLOTS:
Clothing: headwear, topwear, topunderwear, bottomwear, bottomunderwear, footwear, footunderwear
Accessories: head-accessory, ears-accessory, eyes-accessory, mouth-accessory, neck-accessory, body-accessory, arms-accessory, hands-accessory, waist-accessory, bottom-accessory, legs-accessory, foot-accessory

CRITICAL RULES:
1. WORLD STATE & LISTS: Whenever an outfit is listed (including in [World state], e.g. "${userName} — outfit: Dark blue denim jeans, dark grey button down shirt, grey sneakers"), you MUST output "wear" commands for all those items!
2. NARRATIVE ACTIONS: If someone puts on, changes, or removes clothes in the text, output the corresponding "wear" or "remove" commands.
3. REMOVAL: If an item is taken off or a body part is bare (e.g. bare feet), output a "remove" command for that slot.
4. Output plain text commands ONLY, one per line. Do NOT write explanations, markdown fences, or JSON.
5. ONLY output [none] if absolutely no clothing items, outfits, or changes are mentioned anywhere in the text.`;

        const promptText = `${dynamicPrompt}\n\n${currentOutfitBlock}\n\nRecent Messages:\n${recentMessages}\n\nOutput commands:`;
        
        console.log(`[AutoOutfitSystem] Checking outfits for Character: "${charName}" and User: "${userName}"...`);
        console.log('[AutoOutfitSystem] Prompt sent to LLM:\n', promptText);
        
        try {
            const result = await generateRaw({
                prompt: promptText,
                systemPrompt: "You are a precise outfit command extractor. Output only valid outfit commands or [none]."
            });

            if (!result) {
                throw new Error('No output generated from generation');
            }
            
            console.log('[AutoOutfitSystem] Generated result:', result);
            
            const commands = this.parseGeneratedText(result);
            
            if (commands.length > 0) {
                console.log(`[AutoOutfitSystem] Found ${commands.length} commands, processing...`);
                await this.processCommandBatch(commands);
            } else {
                console.log('[AutoOutfitSystem] No outfit commands found in response');
            }
            
        } catch (error) {
            console.error('[AutoOutfitSystem] Generation failed:', error);
            await this.tryFallbackGeneration(promptText);
        }
    }

    async tryFallbackGeneration(promptText) {
        try {
            const { generateQuietPrompt } = getContext();
            
            if (!generateQuietPrompt) {
                throw new Error('generateQuietPrompt not available');
            }
            
            const result = await generateQuietPrompt({
                quietPrompt: promptText
            });

            if (!result) {
                throw new Error('No output generated from fallback generation');
            }
            
            console.log('[AutoOutfitSystem] Fallback result:', result);
            
            const commands = this.parseGeneratedText(result);
            
            if (commands.length > 0) {
                await this.processCommandBatch(commands);
            }
            
        } catch (fallbackError) {
            console.error('[AutoOutfitSystem] Fallback generation also failed:', fallbackError);
            throw new Error(`Both generation methods failed: ${fallbackError.message}`);
        }
    }

    parseGeneratedText(text) {
        if (!text) return [];
        
        const commands = [];
        // Matcht sowohl outfit-system_... als auch user-outfit-system_...
        const matches = text.matchAll(/(user-)?outfit-system_(\w+)_([\w-]+)\(([^)]*)\)/g);
        
        for (const match of matches) {
            commands.push(match[0]);
        }
        
        console.log(`[AutoOutfitSystem] Found ${commands.length} commands:`, commands);
        return commands;
    }


    

    async processCommandBatch(commands) {
        if (!commands || commands.length === 0) {
            console.log('[AutoOutfitSystem] No commands to process');
            return;
        }

        console.log(`[AutoOutfitSystem] Processing batch of ${commands.length} commands`);
        
        const successfulCommands = [];
        const failedCommands = [];
        
        for (const command of commands) {
            try {
                const result = await this.processSingleCommand(command);
                if (result.success) {
                    successfulCommands.push(result);
                } else {
                    failedCommands.push({ command, error: result.error });
                }
            } catch (error) {
                failedCommands.push({ command, error: error.message });
                console.error(`Error processing command "${command}":`, error);
            }
        }
        
        if (successfulCommands.length > 0 && extension_settings.outfit_tracker?.enableSysMessages) {
            console.log(`[AutoOutfitSystem] Showing ${successfulCommands.length} popup messages`);
            
            const messagesByCharacter = {};
            successfulCommands.forEach(({ message }) => {
                const charName = message.match(/(\w+) put on|removed|changed/)?.[1] || 'Character';
                if (!messagesByCharacter[charName]) {
                    messagesByCharacter[charName] = [];
                }
                messagesByCharacter[charName].push(message);
            });
            
            for (const [charName, messages] of Object.entries(messagesByCharacter)) {
                if (messages.length === 1) {
                    this.showPopup(messages[0], 'info');
                } else {
                    this.showPopup(`${charName} made multiple outfit changes.`, 'info');
                }
                await this.delay(1000);
            }
            
            this.updateOutfitPanel();
        }
        
        if (failedCommands.length > 0) {
            console.warn(`[AutoOutfitSystem] ${failedCommands.length} commands failed:`, failedCommands);
        }
        
        console.log(`[AutoOutfitSystem] Batch completed: ${successfulCommands.length} successful, ${failedCommands.length} failed`);
    }

    async processSingleCommand(command) {
        try {
            const match = command.match(/(user-)?outfit-system_(\w+)_([\w-]+)\(([^)]*)\)/);
            if (!match) {
                throw new Error(`Invalid command format: ${command}`);
            }
            
            const [, isUserPrefix, action, slot, value] = match;
            const cleanValue = value.replace(/"/g, '').trim();
            const target = isUserPrefix ? 'user' : 'bot';
            
            console.log(`[AutoOutfitSystem] Processing (${target}): ${action} ${slot} "${cleanValue}"`);
            
            const targetManager = (target === 'user' && this.userManager) ? this.userManager : this.outfitManager;
            const message = await this.executeCommand(action, slot, cleanValue, targetManager);
            
            return {
                success: true,
                command,
                message,
                action,
                slot,
                value: cleanValue,
                target
            };
            
        } catch (error) {
            return {
                success: false,
                command,
                error: error.message
            };
        }
    }

    async executeCommand(action, slot, value, manager = this.outfitManager) {
        const validSlots = [...manager.slots];
        
        if (!validSlots.includes(slot)) {
            throw new Error(`Invalid slot: ${slot}. Valid slots: ${validSlots.join(', ')}`);
        }

        if (!['wear', 'remove', 'change'].includes(action)) {
            throw new Error(`Invalid action: ${action}. Valid actions: wear, remove, change`);
        }

        return await manager.setOutfitItem(slot, action === 'remove' ? 'None' : value);
    }

    updateOutfitPanel() {
        setTimeout(() => {
            try {
                if (window.botOutfitPanel && window.botOutfitPanel.isVisible) {
                    window.botOutfitPanel.outfitManager.loadOutfit();
                    window.botOutfitPanel.renderContent();
                    console.log('[AutoOutfitSystem] Bot outfit panel updated');
                }
                if (window.userOutfitPanel && window.userOutfitPanel.isVisible) {
                    window.userOutfitPanel.outfitManager.loadOutfit(); // HIER: outfitManager statt userManager
                    window.userOutfitPanel.renderContent();
                    console.log('[AutoOutfitSystem] User outfit panel updated');
                }
            } catch (error) {
                console.error('Failed to update outfit panels:', error);
            }
        }, 500);
    }

    getLastMessages(count = 7) {
        try {
            const { getContext } = SillyTavern ? { getContext: SillyTavern.getContext } : { getContext: () => ({}) };
            const context = (typeof getContext === 'function' ? getContext() : {}) || {};
            const chat = context.chat;
            const userName = context.name1 || 'User';
            const charName = this.outfitManager?.character || context.name2 || 'Character';
            
            if (!chat || !Array.isArray(chat) || chat.length === 0) {
                console.log('[AutoOutfitSystem] No chat or empty chat array');
                return '';
            }
            
            // Filtere leere Nachrichten und reine Bild-Platzhalter heraus
            const validMessages = chat.filter(msg => {
                if (!msg || typeof msg !== 'object') return false;
                const text = (msg.mes || msg.extra?.display_text || '').trim();
                if (!text || text === 'Generated image') return false;
                return true;
            });
            
            if (validMessages.length === 0) {
                console.log('[AutoOutfitSystem] No valid messages found');
                return '';
            }
            
            const recentMessages = validMessages.slice(-count);
            return recentMessages.map(msg => {
                const speaker = msg.is_user ? userName : (msg.name || charName);
                const content = msg.mes || msg.extra?.display_text || '';
                return `${speaker}: ${content}`;
            }).join('\n\n');
            
        } catch (error) {
            console.error('Error getting last messages:', error);
            return '';
        }
    }

    showPopup(message, type = 'info') {
        try {
            if (typeof toastr !== 'undefined') {
                const options = {
                    timeOut: type === 'error' ? 5000 : 3000,
                    extendedTimeOut: type === 'error' ? 10000 : 5000
                };
                
                switch(type) {
                    case 'error':
                        toastr.error(message, 'Outfit System', options);
                        break;
                    case 'warning':
                        toastr.warning(message, 'Outfit System', options);
                        break;
                    case 'success':
                        toastr.success(message, 'Outfit System', options);
                        break;
                    default:
                        toastr.info(message, 'Outfit System', options);
                }
            }
        } catch (error) {
            console.error('Failed to show popup:', error);
        }
    }

    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    getStatus() {
        return {
            enabled: this.isEnabled,
            hasPrompt: !!this.systemPrompt,
            promptLength: this.systemPrompt?.length || 0,
            isProcessing: this.isProcessing,
            consecutiveFailures: this.consecutiveFailures,
            currentRetryCount: this.currentRetryCount,
            maxRetries: this.maxRetries
        };
    }

    async manualTrigger() {
        if (this.isProcessing) {
            this.showPopup('Auto outfit check already in progress.', 'warning');
            return;
        }
        
        try {
            this.showPopup('Manual outfit check started...', 'info');
            await this.processOutfitCommands();
        } catch (error) {
            this.showPopup(`Manual trigger failed: ${error.message}`, 'error');
        }
    }

    setPrompt(prompt) {
        this.systemPrompt = prompt || this.getDefaultPrompt();
        return '[Outfit System] System prompt updated.';
    }

    resetToDefaultPrompt() {
        this.systemPrompt = this.getDefaultPrompt();
        return '[Outfit System] Reset to default prompt.';
    }
}
