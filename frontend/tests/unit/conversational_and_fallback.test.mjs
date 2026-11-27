import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTextForSpeech,
  selectBestConversationalVoice,
  buildConversationalQuestionDialogue,
} from '../../src/features/interview/utils/conversationalDialogue.ts';
import {
  DeepgramTranscriptAccumulator,
  DeepgramCoordinator,
} from '../../src/features/interview/hooks/useDeepgramSTT.ts';

describe('1. Natural Conversational Dialogue & Voice Selection', () => {
  it('normalizes technical acronyms and symbols for natural spoken delivery', () => {
    const raw = 'Explain how you design a RESTful API using SQL and PostgreSQL with CI/CD on AWS.';
    const normalized = normalizeTextForSpeech(raw);

    assert.match(normalized, /Rest-ful/);
    assert.match(normalized, /A-P-I/);
    assert.match(normalized, /Sequel/);
    assert.match(normalized, /Postgres Q L/);
    assert.match(normalized, /C-I C-D/);
    assert.match(normalized, /A-W-S/);
  });

  it('strips bracketed and tag vocalizations ([coughs], *sigh*, <pause>) so TTS does not speak stage directions aloud', () => {
    const rawWithArtifacts = '[coughs] Alright, let\'s look at your approach... *clears throat* How would you handle <pause> Kubernetes deployments?';
    const cleaned = normalizeTextForSpeech(rawWithArtifacts);

    assert.doesNotMatch(cleaned, /\[coughs\]/i);
    assert.doesNotMatch(cleaned, /coughs/i);
    assert.doesNotMatch(cleaned, /\*clears throat\*/i);
    assert.doesNotMatch(cleaned, /<pause>/i);
    assert.match(cleaned, /Alright, let's look at your approach\.\.\./);
    assert.match(cleaned, /Kube-net-ees/);
  });

  it('preserves natural conversational punctuation (commas, em-dashes, ellipses) for speech rhythm', () => {
    const raw = 'Hmm... interesting. Take a moment on this one—what trade-offs did you consider?';
    const normalized = normalizeTextForSpeech(raw);

    assert.match(normalized, /Hmm\.\.\. interesting\./);
    assert.match(normalized, /one—what trade-offs/);
  });

  it('greets candidate warmly on Question 1 with role introduction', () => {
    const q1 = {
      id: 'q-1',
      interview_id: 'int-1',
      question_number: 1,
      text: 'What is your background in distributed systems?',
      category: 'technical',
    };

    const dialogue = buildConversationalQuestionDialogue({
      questionIndex: 0,
      totalQuestions: 5,
      question: q1,
      roleTitle: 'Senior Full Stack Engineer',
    });

    assert.match(dialogue.spokenText, /Hello, welcome to your interview/);
    assert.match(dialogue.spokenText, /I'm Ira, your AI interviewer today/);
    assert.match(dialogue.spokenText, /Senior Full Stack Engineer/);
    assert.match(dialogue.spokenText, /What is your background in distributed systems\?/);
    assert.equal(dialogue.transcriptText, 'Question 1 (TECHNICAL): What is your background in distributed systems?');
  });

  it('provides conversational bridge on subsequent questions using candidate response context', () => {
    const q2 = {
      id: 'q-2',
      interview_id: 'int-1',
      question_number: 2,
      text: 'How do you handle schema migrations with zero downtime?',
      category: 'system_design',
    };

    const dialogue = buildConversationalQuestionDialogue({
      questionIndex: 1,
      totalQuestions: 5,
      question: q2,
      roleTitle: 'Senior Full Stack Engineer',
      previousAnswer: 'I have designed distributed architectures using event driven patterns and microservices for high throughput.',
    });

    // Substantial answer uses contextual bridge prefix
    assert.match(dialogue.spokenText, /That makes sense|Got it|Understood|Thanks for explaining/);
    assert.match(dialogue.spokenText, /system design:/);
    assert.match(dialogue.spokenText, /How do you handle schema migrations with zero downtime\?/);
    assert.equal(dialogue.transcriptText, 'Question 2 (SYSTEM_DESIGN): How do you handle schema migrations with zero downtime?');
  });

  it('selects natural conversational neural voices over robotic SAPI5 desktop voices', () => {
    const voices = [
      { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US' },
      { name: 'Microsoft Zira Desktop - English (United States)', lang: 'en-US' },
      { name: 'Microsoft Jenny Online (Natural) - English (United States)', lang: 'en-US' },
      { name: 'Google US English', lang: 'en-US' },
    ];

    const selected = selectBestConversationalVoice(voices);
    assert.ok(selected);
    assert.equal(selected.name, 'Microsoft Jenny Online (Natural) - English (United States)');
  });

  it('selects Google US English or Apple voices when natural online voices are absent', () => {
    const voices = [
      { name: 'Microsoft David Desktop - English (United States)', lang: 'en-US' },
      { name: 'Google US English', lang: 'en-US' },
    ];

    const selected = selectBestConversationalVoice(voices);
    assert.ok(selected);
    assert.equal(selected.name, 'Google US English');
  });
});

describe('2. Deepgram STT Transparent Browser Fallback', () => {
  it('engages browser SpeechRecognition when token service is unreachable', async () => {
    let fallbackStarted = false;
    let fallbackStopped = false;
    let onresultCallback = null;

    class MockBrowserSpeechRecognition {
      constructor() {
        this.continuous = true;
        this.interimResults = true;
        this.lang = 'en-US';
        this.onresult = null;
        this.onerror = null;
        this.onend = null;
      }
      start() {
        fallbackStarted = true;
        onresultCallback = this.onresult;
      }
      stop() {
        fallbackStopped = true;
      }
    }

    // Mock browser window SpeechRecognition
    globalThis.window = {
      SpeechRecognition: MockBrowserSpeechRecognition,
    };

    const accumulator = new DeepgramTranscriptAccumulator();
    let latestConnectionState = '';
    let latestTranscript = '';

    const coordinator = new DeepgramCoordinator(
      {
        getToken: async () => {
          throw new Error('Supabase Edge Function generate-deepgram-token returned 404 (Not Deployed)');
        },
        onConnectionStateChange: (state) => {
          latestConnectionState = state;
        },
        onTranscriptChange: (res) => {
          latestTranscript = res.combined;
        },
      },
      accumulator
    );

    await coordinator.startListening();

    // Verify fallback state is engaged transparently
    assert.equal(fallbackStarted, true);
    assert.equal(latestConnectionState, 'fallback');
    assert.equal(coordinator.getConnectionState(), 'fallback');

    // Simulate candidate speaking during fallback mode
    if (onresultCallback) {
      onresultCallback({
        resultIndex: 0,
        results: [
          [{ transcript: 'I have extensive experience' }],
        ],
      });
      assert.equal(latestTranscript, 'I have extensive experience');
    }

    // Stop listening flushes candidate answer and stops browser recognition
    const finalAnswer = coordinator.stopListening();
    assert.equal(fallbackStopped, true);
    assert.equal(finalAnswer, 'I have extensive experience');
    assert.equal(coordinator.getConnectionState(), 'idle');

    // Cleanup global mock
    delete globalThis.window;
  });

  it('marks state unavailable when both Deepgram and browser fallback are unavailable', async () => {
    let capturedError = '';
    let capturedState = '';

    const coordinator = new DeepgramCoordinator({
      getToken: async () => {
        throw new Error('Supabase Edge Function not deployed');
      },
      onConnectionStateChange: (state) => {
        capturedState = state;
      },
      onError: (err) => {
        capturedError = err;
      },
    });

    await coordinator.startListening();

    assert.equal(capturedState, 'unavailable');
    assert.match(capturedError, /Supabase Edge Function not deployed/);
  });
});
