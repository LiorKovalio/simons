<script lang="ts">
    export let text: string;
    export let checked: boolean;
    export let disabled: boolean;
</script>

<label class="relative inline-flex items-center cursor-pointer">
    <input
        type="checkbox"
        value=""
        class="sr-only peer"
        bind:checked
        {disabled}
    />
    <div
        class="w-11 h-6 bg-device-color1/[.7] rounded-full peer dark:bg-gray-700
        peer-checked:after:translate-x-full peer-checked:after:border-white
        after:content-[''] after:absolute after:top-0.5 after:left-[2px] after:bg-white
        after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5
        after:transition-all dark:border-gray-600 peer-checked:bg-device-color1
        peer-disabled:bg-gray-200
        peer-focus-visible:ring-4 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-device-color1"
    >
        <!-- inline svg instead of the font-dependent 🞫/✓ glyphs (their
             rendering varies across platforms); positioned like the ::after
             knob so the transition-all rides the same 20px travel, and
             z-10'd above it: both are positioned with no other stacking,
             so the later-generated ::after would otherwise paint over
             the glyph and hide it -->
        <svg
            class="pointer-events-none absolute z-10 top-0.5 left-[2px] h-5 w-5 transition-all
                {checked ? 'translate-x-full' : ''}
                {disabled ? 'text-gray-200' : 'text-device-color1'}"
            viewBox="0 0 20 20"
            fill="currentColor"
            xmlns="http://www.w3.org/2000/svg"
        >
            {#if checked}
                <path
                    d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z"
                />
            {:else}
                <path
                    d="M14.348 14.849a1.2 1.2 0 0 1-1.697 0L10 11.819l-2.651 3.029a1.2 1.2 0 1 1-1.697-1.697l2.758-3.15-2.759-3.152a1.2 1.2 0 1 1 1.697-1.697L10 8.183l2.651-3.031a1.2 1.2 0 1 1 1.697 1.697l-2.758 3.152 2.758 3.15a1.2 1.2 0 0 1 0 1.698z"
                />
            {/if}
        </svg>
    </div>
    <span class="ml-3 text-sm font-medium text-gray-900 dark:text-gray-300"
        >{text}</span
    >
</label>
