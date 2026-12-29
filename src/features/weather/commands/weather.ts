import { SlashCommandBuilder } from 'discord.js';
import { slashCommand } from '../../../core/command.js';
import { UserError } from '../../../core/errors.js';
import { embed } from '../../../core/ui.js';
import { IntegrationError } from '../../../services/integrations/http-client.js';

export default slashCommand({
  category: 'general',
  cooldown: 5,
  defer: 'public',
  data: new SlashCommandBuilder()
    .setName('weather')
    .setDescription('Show the current weather')
    .addStringOption((option) =>
      option
        .setName('place')
        .setDescription('A town or city')
        .setMinLength(2)
        .setMaxLength(100)
        .setRequired(true)
        .setAutocomplete(true),
    ),
  async autocomplete({ integrations }, interaction) {
    const found = await integrations.weather.findPlaces(interaction.options.getFocused());
    return found.filter(({ name }) => name.length <= 100).map(({ name }) => ({ name, value: name }));
  },
  async execute({ integrations: { weather } }, interaction) {
    const typed = interaction.options.getString('place', true);
    try {
      // Suggestions read "Town, Region, Country". The search takes the town, and the rest picks the match.
      const places = await weather.findPlaces(typed.split(',')[0] ?? typed);
      const place = places.find(({ name }) => name === typed) ?? places[0];
      if (!place) throw new UserError(`I do not know a place called "${typed}".`);
      const now = await weather.current(place);
      await interaction.editReply({
        embeds: [
          embed('info', place.name, `**${now.temperature}°C**, ${now.description.toLowerCase()}`)
            .addFields(
              { name: 'Feels like', value: `${now.feelsLike}°C`, inline: true },
              { name: 'Today', value: `${now.low}°C to ${now.high}°C`, inline: true },
              {
                name: 'Rain',
                value: now.rainChance === null ? 'unknown' : `${now.rainChance}%`,
                inline: true,
              },
              { name: 'Wind', value: `${now.windKmh} km/h`, inline: true },
              { name: 'Humidity', value: `${now.humidity}%`, inline: true },
            )
            .setFooter({ text: 'Weather data by Open-Meteo.com' }),
        ],
      });
    } catch (error) {
      if (
        error instanceof IntegrationError &&
        error.kind !== 'rejected' &&
        error.kind !== 'invalid-response'
      ) {
        throw new UserError('The weather service is not answering right now. Try again in a minute.');
      }
      throw error;
    }
  },
});
