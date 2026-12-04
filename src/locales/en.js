// src/locales/en.js
// Source of truth. Edit this file, then run: node scripts/translate-catalog.js

export default {
    "common": {
        "timeString": " in {seconds}s",
        "streakInfo": " 🔥x{streak}",
        "pointsInfo": " (+{points} pts)",
        "scoreEntry": "{rank}. {name} ({score} pts)",
        "roundText": {
            "one": "a round",
            "many": "{totalRounds} rounds"
        },
        "roundPrefixParen": "(Round {currentRound}/{totalRounds}) ",
        "justNow": "just now",
        "unknown": "unknown"
    },
    "trivia": {
        "start": "🎯 Starting {roundText} of Trivia! Topic: {topic}. You have {questionTimeSeconds} seconds to answer each question. Type your answers in chat!",
        "roundPrefix": "[Round {roundNumber}/{totalRounds}] ",
        "question": "{roundPrefix}{difficultyEmoji} TRIVIA: {question} ({timeSeconds}s)",
        "correctAnswer": "{roundPrefix}✅ @{displayName} got it right{timeString}{streakInfo}{pointsInfo}! The answer is: {answer}. {explanation}",
        "timeout": "{roundPrefix}⏱️ Time's up! The answer is: {answer}. {explanation}",
        "stop": "{roundPrefix}🛑 Game stopped. The answer was: {answer}",
        "nextRound": "🎮 Starting Round {roundNumber} of {totalRounds}...",
        "noScores": "No scores recorded.",
        "help": {
            "base": "🎮 Trivia Commands: !trivia (starts a general knowledge game), !trivia [topic] [rounds] (specific topic), !trivia game [rounds] (based on current stream game), !trivia leaderboard",
            "mod": ", !trivia stop, !trivia config <options...>, !trivia resetconfig, !trivia clearleaderboard",
            "nonMod": ". Mods can use additional commands."
        },
        "gameStoppedScores": "🏁 Game stopped. Final Scores: {list}",
        "finalScores": "🏁 Final Scores: {list}",
        "noLeaderboard": "No Trivia stats found for this channel ({channelName}) yet!",
        "leaderboard": "🏆 Trivia Champions in #{channelName}: {list}",
        "leaderboardEntry": "{rank}. {name} ({points} pts, {correct} correct)",
        "NoQuestionEndingGame": "⚠️ Error: Could not generate a question for round {currentRound}. Ending the game.",
        "InvalidQuestionEndingGame": "⚠️ Error: Generated question was invalid. Ending the game.",
        "answerWas": "{roundPrefix}The answer was: {answer}"
    },
    "riddle": {
        "start": "🤔 Starting {roundText} of Riddles! {topicText} You have {questionTimeSeconds} seconds to answer. Type your guesses in chat!",
        "topicText": "Topic: {topic}",
        "noTopicText": "I've got a riddle for you!",
        "roundPrefix": "[Riddle {roundNumber}/{totalRounds}] ",
        "question": "{roundPrefix}❓ RIDDLE: {question} ({timeSeconds}s)",
        "correctAnswer": "{roundPrefix}✅ @{displayName} solved it{timeString}{pointsInfo}! The answer is: {answer}.{explanationText}",
        "timeout": "{roundPrefix}⏱️ Time's up! The answer was: {answer}.{explanationText}",
        "stop": "{roundPrefix}🛑 Riddle game stopped.{explanationText}",
        "stopExplanation": " The answer was: {answer}. {explanation}",
        "stopAnswerOnly": " The answer was: {answer}.",
        "noScores": "No scores recorded for this riddle session.",
        "sessionScores": "🏁 Riddle Session Top Players: {list}",
        "noLeaderboard": "No Riddle stats found for #{channelName} yet!",
        "leaderboard": "🏆 Riddle Masters in #{channelName}: {list}",
        "leaderboardEntry": "{rank}. {name} ({points} pts, {solved} solved)",
        "help": {
            "base": "🤔 Riddle Commands: !riddle (general/current game), !riddle <subject> [<rounds>], !riddle <rounds>, !riddle game [<rounds>]",
            "common": ", !riddle leaderboard, !riddle report <reason>",
            "modStop": ", !riddle stop, !riddle clearleaderboard",
            "modConfig": ", !riddle config difficulty <easy|normal|hard> | questiontime <sec> | pointsbase <num> | pointstimebonus <true|false> | pointsdifficultymultiplier <true|false> | scoretracking <true|false> | maxrounds <num> | keywordslimit <num> | rounddelay <ms>",
            "modReset": ", !riddle resetconfig"
        },
        "gameOver": "{roundPrefix}The riddle is over. The answer was: {answer}. {explanation}",
        "NoRiddleThisTime": "Apologies, I couldn't come up with a riddle this time!",
        "StumpedEndingGame": "I'm stumped! Couldn't think of a new riddle for round {currentRound}. Ending the game."
    },
    "geo": {
        "startGame": "🎮 Geo-Game started!{roundInfo} Guess the location from the game{gameTitleText}! {durationInfo} Type your guesses in chat! First clue incoming...",
        "startReal": "🌍 Geo-Game started!{regionInfo}{roundInfo} Guess the real-world city, landmark, or place! {durationInfo} Type your guesses in chat! First clue incoming...",
        "roundInfo": " ({totalRounds} rounds)",
        "durationInfo": "You have ⏱️ {roundDurationMinutes} minutes per round.",
        "gameTitleText": " \"{gameTitle}\"",
        "regionInfo": " (Region: {regionScope})",
        "nextRound": "🏁 Round {currentRound}/{totalRounds} starting now! Good luck!",
        "clue": "❓ Clue {clueNumber}: {clueText}",
        "correctGuess": "✅ Congrats @{displayName}! You guessed: {locationName}{timeMsg}{streakInfo}{pointsInfo}!",
        "timeout": "⏱️ Time's up! The correct answer was: {locationName}",
        "stopWithAnswer": "🛑 Geo-Game stopped. The answer was: {locationName}",
        "stop": "🛑 Geo-Game stopped.",
        "reveal": "📢 The answer was: {locationName}! {revealText}",
        "noScores": "No scores recorded for this session.",
        "sessionScores": "Top Players: {list}",
        "gameEndedScores": "🏁 Game ended. Final Session Scores: {list}",
        "finalScores": "🏁 Final Session Scores: {list}",
        "summaryPrefix": {
            "guessed": "{roundPrefix}✅ @{displayName} guessed: {locationName}{timeString}{streakInfo}{pointsInfo}! ",
            "timeout": "{roundPrefix}⏱️ Time's up! The location was {locationName}. ",
            "stopped": "{roundPrefix}🛑 Game stopped. The location was {locationName}. ",
            "reveal": "{roundPrefix}📢 The answer was: {locationName}! "
        },
        "roundError": "An error occurred revealing the answer for round {currentRound}.",
        "roundEnded": "The round has ended.",
        "noLeaderboard": "No Geo-Game stats found for this channel ({channelName}) yet!",
        "leaderboard": "🏆 Geo-Game Top Players in #{channelName}: {list}",
        "leaderboardEntry": "{rank}. {name} ({points} pts, {wins} wins)",
        "NoScoresSession": "🏁 Game finished. No scores recorded in this session.",
        "LeaderboardFetchFailed": "Could not fetch the overall channel leaderboard.",
        "NoLocationEndingGame": "⚠️ Error: Could not find a suitable new location for round {currentRound}. Ending the game.",
        "NoClueEndingGame": "⚠️ Error: Could not generate a clue for round {currentRound}. Ending the game."
    },
    "timedGames": {
        "StartingTrivia": "⏰ Timed game! Trivia starts now. Type your answer in chat!",
        "StartingGeo": "⏰ Timed game! Geo-Game starts now. Guess the location in chat!",
        "StartingRiddle": "⏰ Timed game! A riddle starts now. Type your guess in chat!"
    },
    "cmd": {
        "ask": {
            "SorryICouldnT": "Sorry, I couldn't find or generate an answer for that right now.",
            "PleaseAskQuestionAfter": "Please ask a question after the command. Usage: !ask <your question>",
            "HeyThereWhatS": "Hey there! What's on your mind?",
            "SorryICouldnT2": "Sorry, I couldn't retrieve the current context.",
            "ErrorProcessingQuestion": "Sorry, an error occurred while processing your question."
        },
        "auto": {
            "Status": "Auto-chat: {settings}. {usage}",
            "ModeSet": "Auto-chat mode set to {mode}.",
            "Updated": "Updated auto-chat: {settings}"
        },
        "botlang": {
            "BotCurrentlySetSpeak2": "Bot is currently set to speak English (default). Use \"!botlang <language>\" to change.",
            "BotCurrentlySetSpeak4": "Bot is currently set to speak English (default).",
            "BotLanguageHasBeen": "Bot language has been reset to English (default).",
            "SorryICouldnT": "Sorry, I couldn't translate to \"{targetLanguage}\". Please check the language name and try again.",
            "SorryErrorOccurredWhile": "Sorry, an error occurred while setting the bot language.",
            "StatusUsageDetected": "Bot is currently set to speak {currentLanguage} (detected from your Twitch stream language). Use \"!botlang off\" to reset to English or \"!botlang <language>\" to change.",
            "StatusUsageSet": "Bot is currently set to speak {currentLanguage}. Use \"!botlang off\" to reset to English or \"!botlang <language>\" to change.",
            "StatusDetected": "Bot is currently set to speak {currentLanguage} (detected from your Twitch stream language).",
            "StatusSet": "Bot is currently set to speak {currentLanguage} (set by a moderator)."
        },
        "command": {
            "UsageCommandAddAddai": "Usage: !command add/addai/edit/remove/show/options <name> [response/options]",
            "UnknownSubcommandUseAdd": "Unknown subcommand \"{subCommand}\". Use add, addai, edit, remove, show, or options.",
            "PleaseSpecifyCommandName": "Please specify a command name. Usage: !command {p1} <name> <response>",
            "PleaseSpecifyResponseUsage": "Please specify a response. Usage: !command {p1} {commandName} <response>",
            "CommandHasBeenAdded": "Command !{commandName} has been added {p2}.",
            "CommandAlreadyExistsUse": "Command !{commandName} already exists. Use \"!command edit\" to update it.",
            "ErrorAddingCommandPlease": "Error adding command. Please try again later.",
            "PleaseSpecifyCommandName2": "Please specify a command name. Usage: !command edit <name> <response>",
            "PleaseSpecifyNewResponse": "Please specify a new response. Usage: !command edit {commandName} <response>",
            "CommandHasBeenUpdated": "Command !{commandName} has been updated.",
            "CommandNotFoundUse": "Command !{commandName} not found. Use \"!command add\" to create it.",
            "ErrorEditingCommandPlease": "Error editing command. Please try again later.",
            "PleaseSpecifyCommandName3": "Please specify a command name. Usage: !command remove <name>",
            "CommandHasBeenRemoved": "Command !{commandName} has been removed.",
            "CommandNotFound": "Command !{commandName} not found.",
            "ErrorRemovingCommandPlease": "Error removing command. Please try again later.",
            "PleaseSpecifyCommandName4": "Please specify a command name. Usage: !command show <name>",
            "ErrorFetchingCommandPlease": "Error fetching command. Please try again later.",
            "UsageCommandOptionsName": "Usage: !command options <name> <key>=<value>",
            "UsageCommandOptionsPermission": "Usage: !command options {commandName} permission=moderator or cooldown=30",
            "InvalidPermissionValidOptions": "Invalid permission. Valid options: {p1}",
            "CooldownMustNonNegative": "Cooldown must be a non-negative number (in seconds).",
            "InvalidTypeValidOptions": "Invalid type. Valid options: text, prompt",
            "UnknownOptionAvailablePermission": "Unknown option \"{key}\". Available: permission, cooldown, type",
            "NoValidOptionsProvided": "No valid options provided.",
            "OptionsUpdated": "Options for !{commandName} updated: {changes}",
            "ErrorUpdatingOptionsPlease": "Error updating options. Please try again later."
        },
        "disable": {
            "UsageDisableCommandnameExample": "Usage: !disable <commandName>. Example: !disable trivia",
            "UnknownCommandAvailableCommands": "Unknown command '{commandToDisable}'. Available commands: {p2}",
            "SorryThereWasError": "Sorry, there was an error disabling the command. Please try again later."
        },
        "enable": {
            "UsageEnableCommandnameExample": "Usage: !enable <commandName>. Example: !enable trivia",
            "UnknownCommandAvailableCommands": "Unknown command '{commandToEnable}'. Available commands: {p2}",
            "SorryThereWasError": "Sorry, there was an error enabling the command. Please try again later."
        },
        "followage": {
            "SorryFollowageDataCurrently": "Sorry, followage data is currently unavailable. The broadcaster may need to re-authenticate.",
            "SorryCouldnTDetermine": "Sorry, couldn't determine the broadcaster ID.",
            "UserNotFound": "User \"{targetUsername}\" not found.",
            "HaveBeenFollowing": "{displayName}, you have been following {p2} for {duration}!",
            "HasBeenFollowing": "{targetDisplayName} has been following {p2} for {duration}!",
            "AreNotFollowing": "{displayName}, you are not following {p2}.",
            "NotFollowing": "{targetDisplayName} is not following {p2}.",
            "SorryThereWasError": "Sorry, there was an error checking followage. Please try again later."
        },
        "game": {
            "IDonTSee": "I don't see a game set for the stream right now.",
            "SorryErrorOccurredWhile": "Sorry, an error occurred while processing the !game command.",
            "CouldnTDetermineCurrent": "Couldn't determine the current game. The channel might not be streaming a game.",
            "CouldnTFetchStream": "Couldn't fetch the stream thumbnail. The channel might be offline.",
            "AiCouldnTAnalyze": "AI couldn't analyze the {officialGameName} gameplay initially.",
            "SorryThereWasError": "Sorry, there was an error analyzing the stream.",
            "ICouldnTDetermine": "I couldn't determine the current game.",
            "CurrentlyPlayingTryGame": "Currently playing {gameName}. Try \"!game [your question]\" for specific help with the game.",
            "CurrentGame": "Current game: {gameName}",
            "IMFetchingCurrent": "I'm fetching the current game info. Please try \"!game {helpQuery}\" again in a few seconds, or include the game name like \"!search <game> {helpQuery}\".",
            "SorryICouldnT": "Sorry, I couldn't find specific help for \"{helpQuery}\" in {gameName} right now.",
            "SorryErrorOccurredWhile2": "Sorry, an error occurred while searching for help with \"{helpQuery}\".",
            "LeaderboardFetchFailed": "Sorry, couldn't fetch the leaderboard right now.",
            "ClearLeaderboardFailed": "An unexpected error occurred while trying to clear the leaderboard.",
            "ResetConfigFailed": "An unexpected error occurred while trying to reset the configuration.",
            "ReportFailed": "An error occurred while trying to initiate the report.",
            "StreamGameFetchFailed": "Error getting current stream game.",
            "StartGameFailed": "An unexpected error occurred trying to start the game."
        },
        "gameHandlerUtils": {
            "ThereNoActiveStop": "There is no active {gameName} to stop.",
            "OnlyGameInitiatorMods": "Only the game initiator, mods, or the broadcaster can stop the current game.",
            "OnlyModsOrBroadcaster": "Only mods or the broadcaster can clear the leaderboard.",
            "AttemptingClearLeaderboardData": "Attempting to clear {gameName} leaderboard data for this channel. This may take a moment...",
            "OnlyModsOrBroadcaster2": "Only mods or the broadcaster can reset the game configuration.",
            "PleaseProvideReasonReporting": "Please provide a reason for reporting. Usage: !{commandName} report <your reason>",
            "CouldNotProcessReport": "Could not process your report request at this time.",
            "OnlyModsOrBroadcaster3": "Only mods or the broadcaster can configure the game.",
            "MaximumNumberRoundsStarting": "Maximum number of rounds is {maxRounds}. Starting a {maxRounds}-round game."
        },
        "geo": {
            "CouldNotDetectCurrent": "Could not detect the current game. Please specify one: !geo game <Game Title> [rounds]",
            "GeoGameGeoRegion": "Geo-Game: !geo [region] [rounds] (start real), !geo game [Title] [rounds] (start game), !geo stop (mods/initiator), !geo config <opts...> (mods), !geo resetconfig (mods), !geo leaderboard, !geo clearleaderboard (mods), !geo report <reason...>, !geo help",
            "UnknownCommandFormatOr": "Unknown command format or extra arguments provided. Use !geo help."
        },
        "deslop": {
            "TurnedOn": "De-Slop is on. I'll cut the AI-sounding filler from what I write. Turn it off with !deslop off.",
            "TurnedOff": "De-Slop is off. Turn it back on with !deslop on.",
            "StatusOn": "De-Slop is on. Mods can turn it off with !deslop off.",
            "StatusOff": "De-Slop is off. Mods can turn it on with !deslop on.",
            "SorrySomethingWentWrong": "Sorry, I couldn't change that setting. Please try again later."
        },
        "help": {
            "CommandList": "You can find my command list here: {url}"
        },
        "memory": {
            "UsageRemember": "Usage: !remember <fact>. Example: !remember gary = the rubber duck on the desk",
            "Remembered": "Got it, I'll remember that.",
            "UpdatedMemory": "Got it, I updated what I knew about that.",
            "MemoryFull": "My memory for this channel is full. Use !forget <phrase> to make room.",
            "CouldNotRemember": "I couldn't work out what to file that under. Try: !remember <phrase> = <what it means>",
            "MemoryIsOff": "Memory is off in this channel. A mod can turn it on with !memory on.",
            "UsageForget": "Usage: !forget <phrase>",
            "ForgotCount": "Forgot {count} memories matching \"{phrase}\".",
            "NothingToForget": "I don't have anything stored about \"{phrase}\".",
            "ForgotUser": "Done. I've forgotten what I knew about you here and won't remember you going forward.",
            "TurnedOn": "Memory is on. I'll remember this channel's lore and in-jokes. Turn it off with !memory off.",
            "TurnedOff": "Memory is off. I won't capture or use channel memories. Turn it back on with !memory on.",
            "StatusOn": "Memory is on with {count} memories stored. Mods: !memory off | !remember <fact> | !forget <phrase>. Anyone: !forgetme",
            "StatusOff": "Memory is off with {count} memories stored. Mods can turn it on with !memory on.",
            "SorrySomethingWentWrong": "Sorry, something went wrong with my memory. Please try again later."
        },
        "ping": {
            "Pong": "Pong!"
        },
        "quote": {
            "NoQuotesYetAdd": "No quotes yet. Add one with \"!quote add <text [- author]>\"",
            "QuoteNotFound": "Quote #{id} not found.",
            "NoQuotesYet": "No quotes yet.",
            "UsageQuoteSearchTerm": "Usage: !quote search <term>",
            "NoQuotesMatching": "No quotes matching \"{term}\".",
            "UsageQuoteQuote12": "Usage: !quote | !quote 12 | !quote add <text [- author]> | !quote last | !quote search <term> | !quote delete <id> | !quote edit <id> <text>",
            "UsageQuoteAddText": "Usage: !quote add <text [- author]>",
            "QuoteTooLongMax": "Quote too long (max {MAX_QUOTE_LENGTH} chars).",
            "AddedQuote": "Added quote #{quoteId}: \"{text}\"{suffix}",
            "OnlyModsBroadcasterCan": "Only mods/broadcaster can delete quotes.",
            "UsageQuoteDeleteId": "Usage: !quote delete <id>",
            "OnlyModsBroadcasterCan2": "Only mods/broadcaster can edit quotes.",
            "UsageQuoteEditId": "Usage: !quote edit <id> <text [- author]>",
            "SorrySomethingWentWrong": "Sorry, something went wrong handling !quote.",
            "Deleted": "Deleted quote #{id}.",
            "Updated": "Updated quote #{id}.",
            "NotFound": "Quote #{id} not found."
        },
        "riddle": {
            "OnlyGameInitiatorMods": "Only the game initiator, mods, or the broadcaster can stop the riddle game.",
            "ICanTStop": "I can't stop myself!"
        },
        "search": {
            "PleaseProvideSomethingSearch": "Please provide something to search for. Usage: !search <your query>",
            "SorryICouldnT": "Sorry, I couldn't retrieve the current context to perform the search.",
            "SorryICouldnT2": "Sorry, I couldn't find information about \"{userQuery}\" right now.",
            "SorryErrorOccurredWhile": "Sorry, an error occurred while searching."
        },
        "so": {
            "Usage": "Usage: !so <username>",
            "UserNotFound": "User \"{targetUsername}\" not found.",
            "OwnChannel": "You can't shout out the channel you're in!",
            "LiveNow": "Go show {targetDisplayName} some love! They're live right now playing {game}: {url}",
            "LastPlaying": "Go check out {targetDisplayName}! They were last playing {game}: {url}",
            "NoGame": "Go check out {targetDisplayName}: {url}",
            "SorryThereWasError": "Sorry, there was an error sending the shoutout. Please try again later."
        },
        "timer": {
            "UsageTimerAddAddai": "Usage: !timer add/addai/edit/interval/lines/enable/disable/remove/show/list <name> [...]",
            "UnknownSubcommandUseAdd": "Unknown subcommand \"{subCommand}\". Use add, addai, edit, interval, lines, enable, disable, remove, show, or list.",
            "PleaseSpecifyTimerName": "Please specify a timer name. {usage}",
            "TimerNameSanitizedNothing": "Timer name sanitized to nothing — try a name with letters or numbers.",
            "ReservedWordCanT": "\"{timerName}\" is a reserved word and can't be used as a timer name.",
            "PleaseSpecifyIntervalBetween": "Please specify an interval between {MIN_INTERVAL_MINUTES} and {MAX_INTERVAL_MINUTES} minutes. {usage}",
            "TimerTextMustCharacters": "Timer text must be {MAX_RESPONSE_LENGTH} characters or fewer.",
            "TimersFireWithoutTriggering": "Timers fire without a triggering user, so these variables aren't supported: {p1}",
            "TimerAddedFiresEvery": "Timer \"{timerName}\" added{p2} — fires every {intervalMinutes}m when the stream is live and chat is active.",
            "TimerAlreadyExistsUse": "Timer \"{timerName}\" already exists. Use \"!timer edit\" to update it.",
            "PleaseSpecifyTimerName2": "Please specify a timer name. Usage: !timer edit <name> <message>",
            "PleaseSpecifyNewText": "Please specify the new text. Usage: !timer edit {timerName} <message>",
            "TimerNotFoundUse": "Timer \"{timerName}\" not found. Use \"!timer add\" to create it.",
            "TimerHasBeenUpdated": "Timer \"{timerName}\" has been updated.",
            "ErrorEditingTimerPlease": "Error editing timer. Please try again later.",
            "UsageTimerIntervalName": "Usage: !timer interval <name> <minutes>",
            "IntervalMustBetweenMinutes": "Interval must be between {MIN_INTERVAL_MINUTES} and {MAX_INTERVAL_MINUTES} minutes.",
            "TimerNowFiresEvery": "Timer \"{timerName}\" now fires every {intervalMinutes}m.",
            "TimerNotFound": "Timer \"{timerName}\" not found.",
            "ErrorUpdatingTimerPlease": "Error updating timer. Please try again later.",
            "UsageTimerLinesName": "Usage: !timer lines <name> <count>",
            "ChatLinesMustBetween": "Chat lines must be between 0 and {MAX_MIN_CHAT_LINES}.",
            "UsageTimerName": "Usage: !timer {p1} <name>",
            "PleaseSpecifyTimerName3": "Please specify a timer name. Usage: !timer remove <name>",
            "TimerHasBeenRemoved": "Timer \"{timerName}\" has been removed.",
            "ErrorRemovingTimerPlease": "Error removing timer. Please try again later.",
            "PleaseSpecifyTimerName4": "Please specify a timer name. Usage: !timer show <name>",
            "TimerEveryMMin": "Timer \"{timerName}\"{typeInfo}{statusInfo} — every {intervalMinutes}m, min {minChatLines} lines: {response}",
            "ErrorFetchingTimerPlease": "Error fetching timer. Please try again later.",
            "NoTimersConfiguredUse": "No timers configured. Use \"!timer add <name> <minutes> <message>\" to create one.",
            "Timers": "Timers ({length}): {summary}",
            "ErrorListingTimersPlease": "Error listing timers. Please try again later.",
            "PleaseSpecifyPrompt": "Please specify a prompt. {usage}",
            "PleaseSpecifyMessage": "Please specify a message. {usage}",
            "TimerEnabled": "Timer \"{timerName}\" has been enabled.",
            "TimerDisabled": "Timer \"{timerName}\" has been disabled.",
            "LinesCleared": "Timer \"{timerName}\" no longer requires chat activity to fire.",
            "LinesSet": "Timer \"{timerName}\" now requires {minChatLines} chat lines between fires.",
            "ErrorAddingTimer": "Error adding timer. Please try again later.",
            "MaxTimersReached": "Channel {channelName} already has the maximum of {max} timers"
        },
        "translate": {
            "UsageTranslateLanguageUser": "Usage: !translate <language> [user] | !translate stop [user|all]",
            "OnlyModsOrBroadcaster": "Only mods or the broadcaster can stop all translations.",
            "OkayStoppedTranslationsGlobally": "Okay, stopped translations globally for {count} user(s).",
            "SorryErrorOccurredTrying": "Sorry, an error occurred trying to stop all translations.",
            "OnlyModsOrBroadcaster2": "Only mods or the broadcaster can manage translation for other users.",
            "PleaseSpecifyLanguageExample": "Please specify a language. Example: !translate spanish",
            "SorryErrorOccurredWhile": "Sorry, an error occurred while processing the translate command.",
            "UserNotFound": "User \"{targetUsername}\" not found."
        },
        "commandProcessor": {
            "NotAvailableOnPlatform": "!{command} is not available on {platform}.",
            "OopsSomethingWentWrong": "Oops! Something went wrong trying to run !{command}."
        },
        "messageHandlers": {
            "OkayStoppedTranslationsGlobally": "Okay, stopped translations globally for {count} user(s).",
            "OnlyModsBroadcasterCan": "Only mods/broadcaster can stop translation for others.",
            "TranslationStopped": "Translation stopped.",
            "TranslationAlreadyOff": "Translation was already off.",
            "StoppedTranslationFor": "Stopped translation for {user}.",
            "TranslationAlreadyOffFor": "Translation was already off for {user}."
        },
        "timedgames": {
            "StatusOff": "Timed games are off. When on, the bot starts a game every {minutes} min from: {games}. Turn them on with !timedgames on",
            "StatusOn": "Timed games are on: a game every {minutes} min while live, from: {games}. Next up: {next}",
            "TurnedOn": "Timed games are on. The bot starts a game every {minutes} min while the stream is live, from: {games}.",
            "TurnedOff": "Timed games are off. Games now start only from chat commands.",
            "IntervalInvalid": "Give the interval in whole minutes, from {min} to {max}. Example: !timedgames interval 30",
            "IntervalSet": "Timed games now start every {minutes} min.",
            "GamesInvalid": "Name one or more of these games: {options}. Example: !timedgames games trivia,riddle",
            "GamesSet": "Timed games now rotate through: {games}.",
            "SaveFailed": "Could not save the timed games settings. Please try again."
        }
    },
    "autoChat": {
        "FirstChatterWelcome": "Welcome to chat, @{displayName}! Glad you're here."
    },
    "result": {
        "trivia": {
            "NoActiveTriviaGame": "No active Trivia game to stop.",
            "TriviaGameStoppedSuccessfully": "Trivia game stopped successfully.",
            "TriviaSettingsUpdated": "Trivia settings updated: {p1}.",
            "SettingsUpdatedMemoryBut": "Settings updated in memory, but failed to save them permanently.",
            "TriviaSettingsNotChanged": "Trivia settings not changed: {p1}.",
            "NoValidConfigurationOptions": "No valid configuration options provided. Use !trivia help config for options.",
            "TriviaConfigurationResetDefaults": "Trivia configuration reset to defaults.",
            "ConfigurationResetMemoryBut": "Configuration reset in memory, but failed to save permanently.",
            "ErrorOccurred": "An error occurred: {p1}",
            "ICouldnTFind": "I couldn't find a recently played Trivia round in this channel to report.",
            "CouldNotIdentifySpecific": "Could not identify a specific question to report from the last game.",
            "ThanksFeedbackQuestionHas": "Thanks for the feedback! The question (\"{p1}...\") has been reported.",
            "SorryErrorOccurredWhile": "Sorry, an error occurred while trying to report the question.",
            "NoSpecificQuestionsFound": "No specific questions found in the last game session to report.",
            "ReportSessionTimedOut": "@{username}, your report session timed out. Please use !trivia report again.",
            "SNotValidRound": "@{username}, that's not a valid round number (1-{maxRound}) from the last game session. Please reply with a valid number or try reporting again.",
            "IFoundRoundBut": "@{username}, I found round {roundNum}, but there was an issue identifying the question for the report. Please try again.",
            "ThanksReportQuestionFrom": "@{username}, thanks! Your report for the question from round {roundNum} (\"{p3}...\") has been submitted.",
            "ErrorOccurredSubmittingReport": "@{username}, an error occurred submitting your report for round {roundNum}. Please try again or contact a mod.",
            "ErrRoundGameInitiatedBy": "A {totalRounds}-round game initiated by you is already in progress (round {currentRound}). Use !trivia stop if needed.",
            "ErrGameAlreadyActivePlease": "A game is already active ({state}). Please wait or use !trivia stop.",
            "ErrErrorStartingGame": "Error starting game: {p1}"
        },
        "geo": {
            "NoActiveGeoGame": "No active Geo-Game round/session to stop in this channel.",
            "GeoGameStoppedSuccessfully": "Geo-Game stopped successfully. Final results (if any) are being reported.",
            "GeoGameSettingsUpdated": "Geo-Game settings updated: {p1}.",
            "SettingsUpdatedMemoryBut": "Settings updated in memory, but failed to save them permanently.",
            "GeoGameSettingsNot": "Geo-Game settings not changed: {p1}.",
            "NoValidConfigurationOptions": "No valid configuration options provided or settings are already up-to-date. Use !geo help config for options.",
            "GeoGameConfigurationReset": "Geo-Game configuration reset to defaults.",
            "ConfigurationResetMemoryBut": "Configuration reset in memory, but failed to save permanently. Please try again.",
            "ICouldnTFind": "I couldn't find a recently played Geo-Game round in this channel to report.",
            "CouldNotIdentifySpecific": "Could not identify a specific location to report from the last game.",
            "SorryErrorOccurredWhile": "Sorry, an error occurred while trying to report the location.",
            "NoSpecificLocationsFound": "No specific locations found in the last game session to report.",
            "ReportSessionTimedOut": "@{username}, your report session timed out. Please use !geo report again.",
            "SNotValidRound": "@{username}, that's not a valid round number (1-{maxRound}) from the last game session. Please reply with a valid number or try reporting again.",
            "IFoundRoundBut": "@{username}, I found round {roundNum}, but there was an issue identifying it for the report. Please try again.",
            "ThanksReportLocationFrom": "@{username}, thanks! Your report for the location from round {roundNum} (\"{p3}...\") has been submitted.",
            "ErrorOccurredSubmittingReport": "@{username}, an error occurred submitting your report for round {roundNum}. Please try again or contact a mod.",
            "ErrRoundGameInitiatedBy": "A {totalRounds}-round game initiated by you is already in progress (currently round {currentRound}). Use !geo stop if needed.",
            "ErrGameAlreadyActiveOr": "A game is already active or ending ({state}). Please wait or use !geo stop.",
            "ErrGameStoppedBeforeFirst": "Game was stopped before the first clue."
        },
        "riddle": {
            "NoActiveRiddleGame": "No active riddle game to stop.",
            "RiddleGameBeingStopped": "Riddle game is being stopped.",
            "RiddleSettingsUpdated": "Riddle settings updated: {p1}.",
            "SettingsChangedMemoryBut": "Settings changed in memory but failed to save.",
            "RiddleGameConfigurationReset": "Riddle game configuration reset to defaults.",
            "ConfigResetMemoryBut": "Config reset in memory but failed to save.",
            "ICouldnTFind2": "I couldn't find any recent riddles in this channel to report.",
            "CouldNotIdentifySpecific": "Could not identify a specific riddle to report.",
            "ThanksFeedbackRiddleHas": "Thanks for the feedback! The riddle (\"{p1}...\") has been reported.",
            "SorryErrorOccurredWhile2": "Sorry, an error occurred while trying to report the riddle.",
            "SNotValidRound": "@{username}, that's not a valid round number (1-{length}). Please try reporting again.",
            "ICouldnTFind3": "@{username}, I couldn't find the riddle for round {roundNum}. Please try reporting again.",
            "ThanksReportRiddleFrom": "@{username}, thanks! Your report for the riddle from round {roundNum} (\"{p3}...\") has been submitted.",
            "ErrorOccurredSubmittingReport": "@{username}, an error occurred submitting your report for round {roundNum}. Please try again.",
            "ErrFailedStartRiddleGame": "Failed to start the riddle game. Could not generate the first riddle.",
            "RiddleSettingsUnchanged": "Riddle settings: {p1}.",
            "NoValidRiddleSettings": "No valid riddle settings changed.",
            "ErrGameAlreadyInProgress": "A riddle game is already in progress (round {currentRound}/{totalRounds}, started by @{initiator})."
        },
        "commandState": {
            "CommandAlwaysAvailableCannot": "The command '{normalizedCommand}' is always available and cannot be disabled.",
            "ErrorDisablingCommandPlease": "Error disabling command '!{commandName}'. Please try again.",
            "ErrorEnablingCommandPlease": "Error enabling command '!{commandName}'. Please try again.",
            "CommandDisabled": "✅ Command '!{commandName}' has been disabled.",
            "CommandAlreadyDisabled": "Command '!{commandName}' was already disabled.",
            "CommandEnabled": "✅ Command '!{commandName}' has been enabled.",
            "CommandAlreadyEnabled": "Command '!{commandName}' was already enabled."
        }
    },
    "change": {
        "trivia": {
            "Difficulty": "Difficulty set to {difficulty}",
            "QuestionTimeSeconds": "Question time set to {time} seconds",
            "InvalidQuestionTimeMust": "Invalid question time \"{questionTimeSeconds}\". Must be between 10 and 120 seconds.",
            "RoundDurationMinutes": "Round duration set to {duration} minutes",
            "InvalidRoundDurationMust": "Invalid round duration \"{roundDurationMinutes}\". Must be between 1 and 10 minutes.",
            "TopicPreferencesUpdated": "Topic preferences updated to: {p1}",
            "BasePoints": "Base points set to {points}",
            "InvalidBasePointsMust": "Invalid base points \"{pointsBase}\". Must be between 1 and 100.",
            "ScoreTrackingEnabled": "Score tracking enabled",
            "ScoreTrackingDisabled": "Score tracking disabled",
            "TimeBonusEnabled": "Time bonus enabled",
            "TimeBonusDisabled": "Time bonus disabled",
            "DifficultyMultiplierEnabled": "Difficulty multiplier enabled",
            "DifficultyMultiplierDisabled": "Difficulty multiplier disabled"
        },
        "geo": {
            "Difficulty": "Difficulty set to {difficulty}",
            "ClueIntervalSeconds": "Clue interval set to {interval} seconds",
            "InvalidClueIntervalMust": "Invalid clue interval \"{clueIntervalSeconds}\". Must be between 30 and 300.",
            "RoundDurationMinutes": "Round duration set to {duration} minutes",
            "InvalidRoundDurationMust": "Invalid round duration \"{roundDurationMinutes}\". Must be between 3 and 20 minutes.",
            "RegionRestrictionsUpdated": "Region restrictions updated to: {p1}",
            "GameTitlePreferencesUpdated": "Game title preferences updated to: {p1}",
            "BasePoints": "Base points set to {points}",
            "InvalidBasePointsMust": "Invalid base points \"{pointsBase}\". Must be between 1 and 100.",
            "ScoreTrackingEnabled": "Score tracking enabled",
            "ScoreTrackingDisabled": "Score tracking disabled",
            "TimeBonusScoringEnabled": "Time bonus scoring enabled",
            "TimeBonusScoringDisabled": "Time bonus scoring disabled",
            "DifficultyMultiplierScoringEnabled": "Difficulty multiplier scoring enabled",
            "DifficultyMultiplierScoringDisabled": "Difficulty multiplier scoring disabled"
        },
        "riddle": {
            "Difficulty": "Difficulty set to {difficulty}",
            "QuestionTimeS": "Question time set to {time}s",
            "InvalidQuestionTime15": "Invalid question time (15-120s)",
            "Invalid": "Invalid {optionName} ({min}-{max})",
            "BasePoints": "Base points set to {value}",
            "MaxRounds": "Max rounds set to {value}",
            "KeywordLimit": "Keyword exclusion limit set to {value}",
            "RoundDelay": "Round delay set to {value}ms",
            "ScoreTrackingEnabled": "Score tracking enabled",
            "ScoreTrackingDisabled": "Score tracking disabled",
            "TimeBonusEnabled": "Time bonus enabled",
            "TimeBonusDisabled": "Time bonus disabled",
            "DifficultyMultiplierEnabled": "Difficulty multiplier enabled",
            "DifficultyMultiplierDisabled": "Difficulty multiplier disabled"
        },
        "common": {
            "None": "None"
        }
    },
    "llm": {
        "Stumped": "I'm a bit stumped on that one! Try asking another way?",
        "error": {
            "Network": "Sorry, I'm having trouble connecting right now. Please try again in a moment.",
            "Timeout": "Sorry, that took too long to process. Please try again.",
            "RateLimited": "I'm getting too many requests right now. Please wait a moment and try again.",
            "Unavailable": "My AI service is temporarily unavailable. Please try again in a moment.",
            "Generic": "Sorry, an error occurred while processing that."
        }
    },
    "usage": {
        "auto": {
            "Help": "Usage: !auto [off|low|medium|high] or !auto config greetings:<on|off> facts:<on|off> questions:<on|off> follows:<on|off> subscriptions:<on|off> raids:<on|off> ads:<on|off>"
        },
        "riddle": {
            "Config": "Usage: !riddle config difficulty <easy|normal|hard> | questiontime <sec> | pointsbase <num> | pointstimebonus <true|false> | pointsdifficultymultiplier <true|false> | scoretracking <true|false> | maxrounds <num> | keywordslimit <num> | rounddelay <ms>"
        },
        "trivia": {
            "Config": "Usage: !trivia config difficulty <easy|normal|hard> time <seconds> duration <minutes> topic <list> scoring <true|false> points <value> timebonus <true|false> difficultymultiplier <true|false>"
        },
        "geo": {
            "Config": "Usage: !geo config difficulty <easy|normal|hard> interval <secs> duration <mins> region <list> game <list> scoring <bool> points <num> timebonus <bool> difficultymultiplier <bool>"
        },
        "timedgames": {
            "Help": "Usage: !timedgames [on|off] | !timedgames interval <minutes> | !timedgames games trivia,geo,riddle"
        }
    }
};
