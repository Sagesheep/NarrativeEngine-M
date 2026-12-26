/** Text the app itself adds to a message, removed before scanning for words the story uses. */

const DICE_OUTCOMES = /\[DICE OUTCOMES:[^\]]*\]/gi;

/** The dice line names every roll category on every turn, so its words say nothing about the scene. */
export function stripDiceOutcomes(text: string): string {
    return text.replace(DICE_OUTCOMES, ' ');
}

/** Also drops the 👥 header line and speaker labels: a name there means "present", not "spoken about". */
export function storyWordsOnly(text: string): string {
    return stripDiceOutcomes(text)
        .split('\n').filter(line => !line.includes('👥')).join('\n')
        .replace(/\[\*\*[^\]\n]*\*\*\]:?/g, ' ');
}
