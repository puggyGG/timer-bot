
import 'dotenv/config';

import {
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits
} from 'discord.js';

const commands = [
  new SlashCommandBuilder()
    .setName('timer')
    .setDescription('Create a new timer'),

  new SlashCommandBuilder()
    .setName('timers')
    .setDescription('View all active server timers'),

  new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Configure server timer settings')
    .addRoleOption(option =>
      option
        .setName('creator_role')
        .setDescription('Role allowed to create timers')
        .setRequired(true)
    )
    .setDefaultMemberPermissions(
      PermissionFlagsBits.Administrator
    ),

  new SlashCommandBuilder()
    .setName('help')
    .setDescription('Learn how to use the timer bot')
];

const { DISCORD_TOKEN, CLIENT_ID } = process.env;

if (!DISCORD_TOKEN || !CLIENT_ID) {
  throw new Error(
    'Missing DISCORD_TOKEN or CLIENT_ID in your .env file!'
  );
}

const rest = new REST({ version: '10' })
  .setToken(DISCORD_TOKEN);

try {
  console.log('Registering slash commands...');

  await rest.put(
    Routes.applicationCommands(CLIENT_ID),
    {
      body: commands.map(command => command.toJSON())
    }
  );

  console.log('Successfully registered all slash commands!');
} catch (error) {
  console.error('Failed to register commands:', error);
}
