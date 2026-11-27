package RT::Extension::RefreshExternalCF;

use strict;
use warnings;

our $VERSION = '6.0.0';

RT->AddJavaScript('refresh-external-cf.js');
RT->AddStyleSheets('refresh-external-cf.css');

=head1 NAME

RT::Extension::RefreshExternalCF - Per-field "refresh" button for Select
custom fields whose values come from RT::CustomFieldValues::External

=head1 DESCRIPTION

For every "Select" custom field whose values source is a subclass of
L<RT::CustomFieldValues::External> (and whose render type is "Select box"
or "Dropdown"), this extension adds a small refresh button beside the
field on edit forms (ticket/asset create and modify, inline edit, Quick
Create, bulk update, SelfService, ...).

Clicking the button asks RT to re-run that field's C<ExternalValues> and
re-renders I<only that field's> select box via htmx, keeping whatever the
user currently has selected (if the value still exists in the new list).
Nothing else on the page is touched and nothing is saved.

=head1 INSTALLATION

=over

=item C<perl Makefile.PL>

=item C<make>

=item C<make install>

May need root permissions.

=item Edit your F</opt/rt6/etc/RT_SiteConfig.pm>

    Plugin('RT::Extension::RefreshExternalCF');

=item Clear your mason cache

    rm -rf /opt/rt6/var/mason_data/obj

=item Restart your webserver

=back

=head1 CONFIGURATION

By default every eligible custom field gets a button. To limit it to
specific fields, list their names or ids:

    Set( @RefreshExternalCFFields, 'Department', 'Cost Center', 42 );

=head2 Lazy loading

Fields listed in C<%RefreshExternalCFLazy> (by name or id) render as a
placeholder holding only their current value(s); the source is not called
until the field is needed:

    Set( %RefreshExternalCFLazy,
        'Orders'   => 'focus',     # load when the user opens/focuses it
        'Big List' => 'visible',   # load when it scrolls into view
    );

A lazy field that is "based on" another field (a cascade child) also loads
whenever the parent's value(s) change. If its source implements
C<ExternalValuesForCategory> or C<ExternalValuesForCategories> (below), only
the categories selected in the parent are fetched -- one, or several for a
multi-value parent (shown grouped by category); otherwise the full list is
loaded once and RT's own cascade code filters it from then on.

=head1 OPTIONAL HOOKS FOR YOUR SOURCE CLASS

=head2 ExternalValuesForCategory CATEGORY

For lazy cascade children: return the same arrayref of hashrefs as
C<ExternalValues>, but only for one category (the parent field's current
value). Called with the parent value as given by the browser, so treat it
as untrusted input.

    sub ExternalValuesForCategory {
        my ( $self, $category ) = @_;
        return [ map { { name => $_, category => $category } }
                 fetch_orders_for_customer($category) ];
    }

=head2 ExternalValuesForCategories CATEGORIES

Optional. Like C<ExternalValuesForCategory>, for several categories in one
call (an arrayref of the parent's selected values). Used instead of calling
C<ExternalValuesForCategory> once per category when present. Include
C<category> in each hashref.

=head2 RefreshExternalValues

RT itself does not cache external values between requests (it only memoizes
them for the duration of one request via C<CachedCustomFieldValues>), so a
plain re-render already calls your C<ExternalValues> again.

If your source class keeps its own cache (in-process, Memcached, a file,
...), implement a C<RefreshExternalValues> method. The refresh helper calls
it, as an object method on a fresh instance, I<only> when the user clicks the
button (not when a lazy field loads), before the values are re-read. For a
lazy cascade child showing only some categories it is called once per
category shown, as C<< RefreshExternalValues( Category => $value ) >>:

    package RT::CustomFieldValues::MySource;
    use base qw(RT::CustomFieldValues::External);

    my %CACHE;

    sub SourceDescription { 'My Source' }

    sub ExternalValues {
        my $self = shift;
        my $cf   = $self->{'__external_cf'};
        return $CACHE{$cf} ||= fetch_from_remote($cf);
    }

    sub RefreshExternalValues {
        my ( $self, %args ) = @_;
        delete $CACHE{ $self->{'__external_cf'} };
        # $args{Category} is set when only one category is shown
    }

=head1 METHODS

=head2 Enabled CUSTOMFIELD

Returns true if the refresh button should be offered for this custom field.

=cut

sub Enabled {
    my $class = shift;
    my $cf    = shift or return 0;

    return 0 unless $cf->id;
    return 0 unless ( $cf->Type // '' ) eq 'Select';
    return 0 unless $cf->IsExternalValues;

    my @only = grep { defined && length } RT->Config->Get('RefreshExternalCFFields');
    if (@only) {
        my %ok = map { lc($_) => 1 } @only;
        return 0 unless $ok{ $cf->id } || $ok{ lc $cf->Name };
    }

    return 1;
}

=head2 IsSelectRenderType RENDERTYPE

The button only makes sense for the select-style render types
("Select box" and "Dropdown"), not radio lists or checkboxes.

=cut

sub IsSelectRenderType {
    my $class = shift;
    my $type  = shift // '';
    return $type eq 'List' || $type eq 'Checkbox' ? 0 : 1;
}

=head2 LazyMode CUSTOMFIELD

Returns C<'focus'> or C<'visible'> if this custom field is configured in
C<%RefreshExternalCFLazy> (by name or id), otherwise undef. Unknown mode
strings are treated as C<'focus'>.

=cut

sub LazyMode {
    my $class = shift;
    my $cf    = shift or return undef;
    return undef unless $class->Enabled($cf);

    my %lazy = RT->Config->Get('RefreshExternalCFLazy');
    return undef unless %lazy;

    my %by_key = map { lc($_) => $lazy{$_} } keys %lazy;
    my $mode   = $by_key{ $cf->id } // $by_key{ lc $cf->Name };
    return undef unless defined $mode;

    $mode = lc $mode;
    return $mode eq 'visible' ? 'visible' : 'focus';
}

=head2 SupportsCategory VALUES

True if the external values object (from C<< $cf->Values >>) can fetch
individual categories, via C<ExternalValuesForCategory> or
C<ExternalValuesForCategories>.

=cut

sub SupportsCategory {
    my $class  = shift;
    my $values = shift or return 0;
    return $values->can('ExternalValuesForCategories') || $values->can('ExternalValuesForCategory') ? 1 : 0;
}

=head2 FetchCategories VALUES, CATEGORIES

The values for the given categories (the parent field's selected values),
as one arrayref of hashrefs: categories in the order given, each sorted the
way RT sorts external values. Uses the source's
C<ExternalValuesForCategories( [CATEGORIES] )> if it has one (one call),
otherwise C<ExternalValuesForCategory( CATEGORY )> once per category.
Values without a C<category> key are attributed to the category they were
fetched for. Dies if the source returns something that isn't an arrayref.

=cut

sub FetchCategories {
    my $class      = shift;
    my $values     = shift;
    my @categories = @_;
    return [] unless @categories;

    my @rows;
    if ( $values->can('ExternalValuesForCategories') ) {
        my $list = $values->ExternalValuesForCategories( [@categories] );
        die "ExternalValuesForCategories did not return an array reference\n"
            unless ref $list eq 'ARRAY';
        @rows = grep { ref $_ eq 'HASH' } @$list;
        if ( @categories == 1 ) {
            $_->{category} //= $categories[0] for @rows;
        }
    }
    else {
        for my $category (@categories) {
            my $list = $values->ExternalValuesForCategory($category);
            die "ExternalValuesForCategory did not return an array reference\n"
                unless ref $list eq 'ARRAY';
            push @rows, map { { category => $category, %$_ } } grep { ref $_ eq 'HASH' } @$list;
        }
    }

    # Group by category in the order requested (anything else first, e.g.
    # values that apply to every category), keeping RT's sort within each.
    my %rank;
    @rank{@categories} = ( 1 .. @categories );
    my $i      = 0;
    my @sorted = map { [ $_, $i++ ] } $values->_SortValues(@rows);
    return [
        map { $_->[0] }
        sort {
            ( $rank{ $a->[0]{category} // '' } // 0 ) <=> ( $rank{ $b->[0]{category} // '' } // 0 )
                || $a->[1] <=> $b->[1]
        } @sorted
    ];
}

=head2 ShowEmptyOption CUSTOMFIELD, ARGS

Mirrors the "(no value)" option rule in RT's
F</Elements/EditCustomFieldSelect>, so lazy placeholders and per-category
lists look like the real widget.

=cut

sub ShowEmptyOption {
    my $class = shift;
    my $cf    = shift;
    my %args  = @_;

    return 0 if $args{Multiple};
    return $args{ShowEmptyOption} if exists $args{ShowEmptyOption};
    return 1 if $cf->MatchPattern('');

    if ( $cf->SupportDefaultValues ) {
        my ($on) = grep { $_->isa( $cf->RecordClassFromLookupType ) } $cf->ACLEquivalenceObjects;
        my $default = $cf->DefaultValues( Object => $on || RT->System );
        return 1 unless defined $default && length $default;
    }
    return 0;
}

=head2 StoredValues CF

Search page only. The distinct values currently set on any record (ticket,
asset, transaction, per the CF's lookup type) for this CF, sorted. Read
as the system user: listing values from records the user can't see is
intended (they come from the same source the user can already see). One
C<SELECT DISTINCT> on ObjectCustomFieldValues; no call to the source.

=cut

sub StoredValues {
    my $class = shift;
    my $cf    = shift or return ();
    return () unless $cf->id;

    my $ocfvs = RT::ObjectCustomFieldValues->new( RT->SystemUser );
    $ocfvs->LimitToCustomField( $cf->id );
    $ocfvs->Limit( FIELD => 'ObjectType', VALUE => $cf->ObjectTypeFromLookupType );
    # Current values only: TicketSQL "=" never matches historical
    # (disabled) rows. DistinctFieldValues skips RT's automatic
    # Disabled = 0 limit, so add it here.
    $ocfvs->Limit( FIELD => 'Disabled', VALUE => 0 );

    my @values = eval { $ocfvs->DistinctFieldValues( Field => 'Content', Order => 'ASC' ) };
    if ($@) {
        RT->Logger->error( "RefreshExternalCF: reading stored values of CF " . $cf->id . " failed: $@" );
        return ();
    }
    return grep { defined && length } @values;
}

=head2 SourceLabel CF

The source's C<SourceDescription>, for the search page's
"Not in ..." group. Falls back to "source".

=cut

sub SourceLabel {
    my $class = shift;
    my $cf    = shift or return 'source';
    # ->Values loads the source class without fetching anything.
    my $desc = eval { my $v = $cf->Values; $v->can('SourceDescription') ? $v->SourceDescription : undef };
    return defined $desc && length $desc ? $desc : 'source';
}

=head2 CurrentValues ARGS

The field's current value(s), worked out the way
F</Elements/EditCustomFieldSelect> does from its C<Default> and C<Values>
arguments.

=cut

sub CurrentValues {
    my $class = shift;
    my %args  = @_;

    my $default = $args{Default};
    my @values  = ref $default eq 'ARRAY' ? @$default : ( defined $default ? ($default) : () );
    @values = grep { defined && length } @values;

    if ( !@values && $args{Values} ) {
        @values = map { $_->Content } @{ $args{Values}->ItemsArrayRef || [] };
    }
    return @values;
}

=head1 AUTHOR

Written for mikeg@bsd-box.net.

=head1 LICENSE AND COPYRIGHT

This software is free software, licensed under the GNU General Public
License, Version 2, June 1991.

=cut

1;
