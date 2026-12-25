<script lang="ts">
    export let btnClass: string = "";
    export let disabled: boolean = false;
</script>

<button
    type="button"
    on:click
    on:mouseover
    on:focus
    {disabled}
    class="text-center font-medium inline-flex items-center justify-center px-5 py-2.5 text-sm text-white rounded-lg
        bg-device-color1
        focus-visible:ring-4 focus-visible:outline-none focus-visible:ring-offset-2
        focus-visible:ring-device-color1
        hover:bg-device-color1/[.7]
        disabled:opacity-50
        {btnClass}"
>
    <slot />
</button>
